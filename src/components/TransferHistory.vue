<script lang="ts">
import { computed, ref, shallowReactive, watch, type Ref } from 'vue'
import { AbiCoder, encodeRlp, id, keccak256, toBeHex, zeroPadValue } from 'ethers'
import { decodeChainId, isHash, rootRpc, type RootBlock, type RootRpc } from '../lib/root-rpc.ts'
import { endpoints } from '../lib/endpoints.ts'

const HISTORY_SECONDS = 3 * 24 * 60 * 60
const LOG_RANGE = 16_384n
const ROOT_SCAN_SIZE = 10
const INTERVAL_SAMPLE_BLOCKS = 2048n
const SENT_MESSAGE = id('SentMessage(uint256,address,address,uint256,uint256,uint64,bool,bytes)')
const ABI = AbiCoder.defaultAbiCoder()
const ZERO_HASH = '0x' + '0'.repeat(64)
const ADDRESS = /^0x[\da-f]{40}$/i
const ADDRESS_TOPIC = /^0x0{24}[\da-f]{40}$/i

export interface Transfer {
  source: string
  destination: string
  hash: string
  from: string
  to: string
  amount: string
  timestamp: number
}

interface BlockPosition {
  height: bigint
  hash: string
}

interface ShardHeader extends BlockPosition {
  timestamp: number
  previousRoot: string
}

interface Receipt {
  block: BlockPosition
  successful: boolean
}

interface OutboxMessage extends Transfer {
  origin: ShardHeader
  logIndex: bigint
  depositHash: string
}

interface ShardHistory {
  tip: BlockPosition
  since: number
  messages: OutboxMessage[]
  reorganized?: boolean
}

interface RootProgress {
  block: BlockPosition
  included: boolean
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid shard RPC response')
  return value as Record<string, unknown>
}

function rpcHash(value: unknown): string {
  if (typeof value !== 'string' || !isHash(value)) throw new Error('Invalid hash in shard RPC response')
  return value.toLowerCase()
}

function quantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][\da-f]*)$/i.test(value)) {
    throw new Error('Invalid quantity in shard RPC response')
  }
  return BigInt(value)
}

const hex = (height: bigint) => '0x' + height.toString(16)
const rlpInteger = (value: bigint) => value === 0n ? '0x' : toBeHex(value)

async function rpc(chain: string, method: string, params: unknown[], signal: AbortSignal): Promise<unknown> {
  const response = await fetch(endpoints.shard(chain), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
  })
  if (!response.ok) throw new Error('Shard RPC is unavailable')
  const reply = object(await response.json())
  if (reply.id !== 1 || reply.jsonrpc !== '2.0' || reply.error || !Object.hasOwn(reply, 'result')) {
    throw new Error('Shard RPC could not complete the request')
  }
  return reply.result
}

async function header(chain: string, height: bigint | 'latest', signal: AbortSignal): Promise<ShardHeader | null> {
  const result = await rpc(chain, 'eth_getHeaderByNumber', [height === 'latest' ? height : hex(height)], signal)
  if (result === null) return null
  const { number, hash, timestamp, extraData } = object(result)
  const blockHeight = quantity(number)
  if ((height !== 'latest' && height !== blockHeight) || typeof extraData !== 'string' || decodeChainId(extraData) !== chain) {
    throw new Error('Unexpected shard header')
  }
  const time = Number(quantity(timestamp))
  if (!Number.isSafeInteger(time)) throw new Error('Invalid shard block timestamp')
  return { height: blockHeight, hash: rpcHash(hash), timestamp: time, previousRoot: ('0x' + extraData.slice(74, 138)).toLowerCase() }
}

async function receipt(chain: string, hash: string, signal: AbortSignal) {
  const result = await rpc(chain, 'eth_getTransactionReceipt', [hash], signal)
  if (result === null) return null
  const { transactionHash, blockHash, blockNumber, status, logs, type } = object(result)
  if (rpcHash(transactionHash) !== hash || !Array.isArray(logs) || (status !== '0x0' && status !== '0x1')) {
    throw new Error('Unexpected shard receipt')
  }
  return { block: { hash: rpcHash(blockHash), height: quantity(blockNumber) }, successful: status === '0x1', logs, type }
}

function outboxLog(raw: unknown, outbox: string) {
  const log = object(raw)
  if (typeof log.address !== 'string' || log.address.toLowerCase() !== outbox ||
      !Array.isArray(log.topics) || log.topics[0]?.toLowerCase() !== SENT_MESSAGE) return null

  const [, destination, from, to] = log.topics
  if (log.removed === true) return null
  if (log.topics.length !== 4 || typeof destination !== 'string' || !isHash(destination) ||
      typeof from !== 'string' || typeof to !== 'string' || !ADDRESS_TOPIC.test(from) || !ADDRESS_TOPIC.test(to) ||
      typeof log.data !== 'string') throw new Error('Invalid outbox event')

  const [amount, gasPrice, gasLimit, isMove, data] = ABI.decode(['uint256', 'uint256', 'uint64', 'bool', 'bytes'], log.data)
  return {
    destination: BigInt(destination).toString(), from: ('0x' + from.slice(26)).toLowerCase(),
    to: ('0x' + to.slice(26)).toLowerCase(), amount: amount as bigint, gasPrice: gasPrice as bigint,
    gasLimit: gasLimit as bigint, isMove: isMove as boolean, data: data as string,
    hash: rpcHash(log.transactionHash), blockHash: rpcHash(log.blockHash), height: quantity(log.blockNumber),
    logIndex: quantity(log.logIndex),
  }
}

function message(source: string, log: NonNullable<ReturnType<typeof outboxLog>>, origin: ShardHeader): OutboxMessage {
  if (origin.hash !== log.blockHash || origin.height !== log.height) throw new Error('The source shard reorganized')
  // QKC DepositTx v0 uses the original block-wide log index and the gas price in the event.
  const deposit = encodeRlp([
    '0x', origin.hash, rlpInteger(log.logIndex), log.from, log.to, rlpInteger(log.amount),
    rlpInteger(log.gasPrice), rlpInteger(log.gasLimit), log.isMove ? '0x01' : '0x', log.data,
  ])
  return {
    source, destination: log.destination, hash: log.hash, from: log.from, to: log.to, amount: log.amount.toString(),
    timestamp: origin.timestamp, origin, logIndex: log.logIndex, depositHash: keccak256('0x7e' + deposit.slice(2)),
  }
}

const transactionKey = (transfer: Transfer): string => transfer.source + ':' + transfer.hash
const messageKey = (event: OutboxMessage): string => event.source + ':' + event.origin.hash + ':' + event.logIndex

async function submittedMessage(transfer: Transfer, outbox: string, signal: AbortSignal) {
  const result = await receipt(transfer.source, transfer.hash, signal)
  if (!result) return null
  if (!result.successful) return { failed: true } as const
  const log = result.logs.map(raw => outboxLog(raw, outbox)).find(event => event && event.hash === transfer.hash &&
    event.from === transfer.from && event.to === transfer.to && event.destination === transfer.destination &&
    event.amount.toString() === transfer.amount)
  if (!log) return { failed: true } as const
  const origin = await header(transfer.source, result.block.height, signal)
  if (!origin || origin.hash !== result.block.hash) return null
  return { message: message(transfer.source, log, origin) } as const
}

async function firstBlockSince(chain: string, tip: ShardHeader, since: number, signal: AbortSignal): Promise<bigint> {
  if (tip.timestamp <= since) return tip.timestamp === since ? tip.height : tip.height + 1n
  const sampleHeight = tip.height > INTERVAL_SAMPLE_BLOCKS ? tip.height - INTERVAL_SAMPLE_BLOCKS : 0n
  const sample = sampleHeight === tip.height ? tip : await header(chain, sampleHeight, signal)
  const elapsed = sample ? tip.timestamp - sample.timestamp : 0
  // Leave a buffer around the estimated start and keep the exact time filter on returned events.
  const paddedWindow = (tip.timestamp - since) * 7 / 6
  const blocks = elapsed > 0
    ? BigInt(Math.ceil(paddedWindow * Number(tip.height - sampleHeight) / elapsed))
    : BigInt(Math.ceil(paddedWindow / 10))
  const guess = tip.height > blocks ? tip.height - blocks : 0n
  const boundary = sample?.height === guess ? sample : await header(chain, guess, signal)
  if (boundary && boundary.timestamp <= since && since - boundary.timestamp <= HISTORY_SECONDS / 2) return guess
  if (guess === 0n && boundary && boundary.timestamp > since) return 0n

  // Fall back to a timestamp search when the shard's block production changed sharply.
  let first = boundary && boundary.timestamp < since ? guess : 0n
  let last = boundary && boundary.timestamp >= since ? guess : tip.height
  while (first < last) {
    const middle = (first + last) / 2n
    const block = await header(chain, middle, signal)
    if (!block) throw new Error('A shard block is unavailable')
    if (block.timestamp < since) first = middle + 1n
    else last = middle
  }
  return first
}

export async function scanShardHistory(chain: string, account: string, outbox: string, since: number,
  previous: ShardHistory | undefined, signal: AbortSignal): Promise<ShardHistory> {
  const tip = await header(chain, 'latest', signal)
  if (!tip) throw new Error('The shard head is unavailable')
  const checkpoint = previous && previous.tip.height <= tip.height
    ? previous.tip.height === tip.height ? tip : await header(chain, previous.tip.height, signal)
    : null
  if (previous && previous.tip.height <= tip.height && !checkpoint) throw new Error('The shard checkpoint is temporarily unavailable')
  const reorganized = !!previous && checkpoint?.hash !== previous.tip.hash
  const resume = previous && !reorganized && since >= previous.since ? previous : undefined
  const messages = new Map(resume?.messages.filter(event => event.timestamp >= since).map(event => [messageKey(event), event]))
  const first = resume && checkpoint && (checkpoint.timestamp >= since || checkpoint.height === tip.height)
    ? resume.tip.height + 1n : await firstBlockSince(chain, tip, since, signal)
  const topic = zeroPadValue(account, 32)

  for (let end = tip.height; end >= first; end -= LOG_RANGE) {
    const start = end - LOG_RANGE + 1n
    const filter = { address: outbox, fromBlock: hex(start < first ? first : start), toBlock: hex(end) }
    const results = await Promise.all([
      rpc(chain, 'eth_getLogs', [{ ...filter, topics: [SENT_MESSAGE, null, topic] }], signal),
      rpc(chain, 'eth_getLogs', [{ ...filter, topics: [SENT_MESSAGE, null, null, topic] }], signal),
    ])
    const headers = new Map([[tip.height, tip]])
    for (const response of results) {
      if (!Array.isArray(response)) throw new Error('Invalid outbox logs')
      for (const raw of response) {
        const log = outboxLog(raw, outbox)
        if (!log || (log.from !== account && log.to !== account)) continue
        let origin = headers.get(log.height)
        if (!origin) {
          origin = await header(chain, log.height, signal) ?? undefined
          if (!origin) throw new Error('An outbox event is missing its source block')
          headers.set(log.height, origin)
        }
        const event = message(chain, log, origin)
        if (event.timestamp >= since) messages.set(messageKey(event), event)
      }
    }
  }
  if (first <= tip.height && (await header(chain, tip.height, signal))?.hash !== tip.hash) {
    throw new Error('The shard history changed during the scan')
  }
  return { tip, since, messages: [...messages.values()], reorganized }
}

export async function isCanonicalSource(event: OutboxMessage, signal: AbortSignal): Promise<boolean> {
  const block = await header(event.source, event.origin.height, signal)
  if (!block) throw new Error('The source block is temporarily unavailable')
  return block.hash === event.origin.hash
}

type RootReader = Pick<RootRpc, 'block' | 'latest' | 'page'>

function shareRead<Key, Result>(cache: Map<Key, Promise<Result>>, key: Key, read: () => Promise<Result>): Promise<Result> {
  const previous = cache.get(key)
  if (previous) return previous
  const current = read()
  cache.set(key, current)
  return current
}

function historyCutoff() {
  return Math.floor(Date.now() / 1000) - HISTORY_SECONDS
}

export function shareRootReads(client: RootReader = rootRpc) {
  const blocks = new Map<string, ReturnType<RootReader['block']>>()
  const pages = new Map<string, ReturnType<RootReader['page']>>()
  let head: ReturnType<RootReader['latest']> | undefined
  const reader: RootReader = {
    block: (selector, signal) => shareRead(blocks, selector, () => client.block(selector, signal)),
    latest: signal => head ??= client.latest(signal),
    page: (from, count, signal) => shareRead(pages, from + ':' + count, () => client.page(from, count, signal)),
  }
  const confirmations = new Map<string, Promise<{ canonical: boolean; root?: RootProgress }>>()
  function confirmation(event: OutboxMessage, cursor: RootProgress | undefined, signal: AbortSignal) {
    return shareRead(confirmations, event.source + ':' + event.origin.hash, async () => {
      const canonical = await isCanonicalSource(event, signal)
      const root = canonical && event.timestamp >= historyCutoff()
        ? await rootProgress(event, cursor, signal, reader) : undefined
      return { canonical, root }
    })
  }
  return { ...reader, confirmation }
}

export async function rootProgress(event: OutboxMessage, previous: RootProgress | undefined,
  signal: AbortSignal, rpcClient: RootReader = rootRpc): Promise<RootProgress | undefined> {
  let anchor: BlockPosition | undefined
  if (previous) {
    const canonical = await rpcClient.block(previous.block.height.toString(), signal)
    if (canonical?.hash.toLowerCase() === previous.block.hash) {
      if (previous.included) return previous
      anchor = previous.block
    }
  }
  if (!anchor && event.origin.previousRoot !== ZERO_HASH) {
    const observed = await rpcClient.block(event.origin.previousRoot, signal)
    if (!observed) return undefined
    anchor = { height: BigInt(observed.number), hash: event.origin.previousRoot }
  }
  const head = await rpcClient.latest(signal)
  if (!head) return undefined
  const first = anchor ? anchor.height + 1n : 0n
  const available = BigInt(head.number) - first + 1n
  if (available <= 0n) {
    return anchor?.hash === head.hash.toLowerCase() ? { block: anchor, included: false } : undefined
  }
  const includesSource = (block: RootBlock) => block.shardBlockHeaders.some(shard =>
    shard.hash.toLowerCase() === event.origin.hash && decodeChainId(shard.extraData) === event.source)

  const next = await rpcClient.block(first.toString(), signal)
  if (!next) throw new Error('The next root block is temporarily unavailable')
  // A canonical child verifies the anchor without requesting the anchor again by height.
  if (anchor && next.parentHash.toLowerCase() !== anchor.hash) return undefined
  const included = includesSource(next)
  if (included || available === 1n) return { block: { height: first, hash: next.hash.toLowerCase() }, included }

  const count = Number(available < BigInt(ROOT_SCAN_SIZE) ? available : BigInt(ROOT_SCAN_SIZE)) - 1
  const blocks = (await rpcClient.page(first + BigInt(count), count, signal)).slice().reverse()
  if (blocks[0]?.parentHash.toLowerCase() !== next.hash.toLowerCase()) return undefined
  const matching = blocks.find(includesSource)
  const block = matching ?? blocks[blocks.length - 1]
  return { block: { height: BigInt(block.number), hash: block.hash.toLowerCase() }, included: !!matching }
}

async function destinationReceipt(event: OutboxMessage, signal: AbortSignal): Promise<Receipt | null> {
  const result = await receipt(event.destination, event.depositHash, signal)
  if (!result) return null
  if (result.type !== '0x7e') throw new Error('Unexpected deposit receipt type')
  return { block: result.block, successful: result.successful }
}

function parseTransfer(value: unknown, chains: ReadonlySet<string>): Transfer | null {
  if (!value || typeof value !== 'object') return null
  const { source, destination, hash, from, to, amount, timestamp } = value as Partial<Transfer>
  if (typeof source !== 'string' || typeof destination !== 'string' || source === destination ||
      !chains.has(source) || !chains.has(destination) || typeof hash !== 'string' || !isHash(hash) ||
      typeof from !== 'string' || !ADDRESS.test(from) || typeof to !== 'string' || !ADDRESS.test(to) ||
      typeof amount !== 'string' || !/^\d{1,78}$/.test(amount) || BigInt(amount) >= 2n ** 256n ||
      typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp < 0) return null
  return { source, destination, hash: hash.toLowerCase(), from: from.toLowerCase(), to: to.toLowerCase(), amount, timestamp }
}

function readSubmission(raw: string, account: string, chains: ReadonlySet<string>): Transfer | null {
  try {
    const transfer = parseTransfer(JSON.parse(raw), chains)
    return transfer?.from === account ? transfer : null
  } catch {
    return null
  }
}

export interface TransferRow {
  id: string
  transfer: Transfer
  message?: OutboxMessage
  root?: BlockPosition
  destination?: Receipt
  sourceFailed?: boolean
  checking?: boolean
  updateError?: boolean
}

function isBlock(value: BlockPosition | undefined): value is BlockPosition {
  return !!value && typeof value.height === 'bigint' && typeof value.hash === 'string' && isHash(value.hash)
}

function readCache(key: string): unknown {
  const raw = sessionStorage.getItem(key)
  if (!raw) return undefined
  try {
    return JSON.parse(raw, (field, value: unknown) =>
      (field === 'height' || field === 'logIndex') && typeof value === 'string' && /^\d{1,78}$/.test(value)
        ? BigInt(value) : value)
  } catch {
    return undefined
  }
}

function writeCache(key: string, data: unknown) {
  try {
    const encoded = JSON.stringify(data, (_field, value: unknown) => typeof value === 'bigint' ? value.toString() : value)
    if (encoded !== sessionStorage.getItem(key)) sessionStorage.setItem(key, encoded)
  } catch {
    // A blocked or full browser store must not interrupt on-chain tracking.
  }
}

function isMessage(value: OutboxMessage | undefined): value is OutboxMessage {
  return !!value && isBlock(value.origin) && typeof value.origin.previousRoot === 'string' &&
    isHash(value.origin.previousRoot) && typeof value.logIndex === 'bigint' &&
    typeof value.depositHash === 'string' && isHash(value.depositHash)
}

function parseRow(entry: unknown, account: string, chains: ReadonlySet<string>): TransferRow | undefined {
  if (!entry || typeof entry !== 'object') return
  const { id, transfer: rawTransfer, message, root, destination, sourceFailed, checking, updateError } = entry as Partial<TransferRow>
  const transfer = parseTransfer(rawTransfer, chains)
  if (!transfer || (transfer.from !== account && transfer.to !== account) || typeof id !== 'string') return
  if (message && !isMessage(message)) return
  const event = message ? { ...message, ...transfer } : undefined
  if (id !== transactionKey(transfer) && (!event || id !== messageKey(event))) return
  if (root && (!event || !isBlock(root))) return
  if (destination && (!root || !isBlock(destination.block) || typeof destination.successful !== 'boolean')) return
  return {
    id, transfer, message: event, root, destination,
    sourceFailed: sourceFailed === true, checking: checking === true, updateError: updateError === true,
  }
}

function saveHistoryRow(key: string, row: TransferRow) {
  writeCache(key + ':row:' + row.id, row)
}

function removeHistoryRow(key: string, id: string) {
  try { sessionStorage.removeItem(key + ':row:' + id) } catch { /* Storage may be unavailable. */ }
}

function loadHistoryRows(key: string, account: string, chains: ReadonlySet<string>, since: number) {
  const rows = new Map<string, TransferRow>()
  try {
    const keys = Object.keys(sessionStorage)
    const prefix = key + ':row:'
    for (const stored of keys.filter(name => name.startsWith(prefix))) {
      try {
        const row = parseRow(readCache(stored), account, chains)
        if (row && stored === prefix + row.id && row.transfer.timestamp >= since) rows.set(row.id, row)
        else sessionStorage.removeItem(stored)
      } catch { /* Other records can still be restored. */ }
    }
    // Migrate earlier session snapshots and submitted hashes without replacing newer rows.
    for (const stored of keys.filter(name => name === key || name.startsWith(key + ':submission:')).sort()) {
      const rowsToMigrate: TransferRow[] = []
      if (stored === key) {
        const snapshot = readCache(key)
        if (Array.isArray(snapshot)) {
          for (const entry of snapshot) {
            const row = parseRow(entry, account, chains)
            if (row) rowsToMigrate.push(row)
          }
        }
      } else {
        const transfer = readSubmission(sessionStorage.getItem(stored) ?? '', account, chains)
        if (transfer) rowsToMigrate.push({ id: transactionKey(transfer), transfer })
      }
      let migrated = true
      for (const row of rowsToMigrate) {
        if (row.transfer.timestamp < since) continue
        if (!rows.has(row.id)) {
          rows.set(row.id, row)
          saveHistoryRow(key, row)
        }
        if (!sessionStorage.getItem(prefix + row.id)) migrated = false
      }
      if (migrated) sessionStorage.removeItem(stored)
    }
  } catch { /* On-chain discovery works independently of session storage. */ }
  return rows
}

function loadShardCheckpoint(key: string, account: string, chain: string, chains: ReadonlySet<string>): ShardHistory | undefined {
  try {
    const data = readCache(key)
    if (!data || typeof data !== 'object') return undefined
    const { tip, since, messages: entries } = data as Partial<ShardHistory>
    if (!isBlock(tip) || typeof since !== 'number' || !Number.isSafeInteger(since) || !Array.isArray(entries)) return undefined
    const messages: OutboxMessage[] = []
    for (const entry of entries) {
      const transfer = parseTransfer(entry, chains)
      if (!isMessage(entry) || !transfer || transfer.source !== chain || entry.origin.height > tip.height ||
          (transfer.to !== account && transfer.from !== account)) return undefined
      messages.push({ ...entry, ...transfer })
    }
    return { tip, since, messages }
  } catch {
    return undefined
  }
}

function saveShardCheckpoint(key: string, scan: ShardHistory) {
  writeCache(key, { tip: scan.tip, since: scan.since, messages: scan.messages })
}

const STATUS_INTERVAL = 12_000
const HISTORY_INTERVAL = 40_000
const PARALLEL_REQUESTS = 4

export function transferStatus(row: TransferRow): string {
  if (row.sourceFailed) return 'Source Transaction Failed'
  if (row.updateError && (!row.message || row.destination)) return 'Status Unavailable'
  if (row.checking) return 'Checking Confirmations'
  if (!row.message) return 'Waiting for Source Shard'
  if (!row.root) return 'Waiting for Root Chain'
  if (row.destination) return row.destination.successful ? 'Received' : 'Destination Transfer Failed'
  return 'Waiting for Destination Shard'
}

async function eachConcurrent<T>(items: T[], signal: AbortSignal, action: (item: T) => Promise<void>) {
  let index = 0
  await Promise.all(Array.from({ length: Math.min(items.length, PARALLEL_REQUESTS) }, async () => {
    while (index < items.length && !signal.aborted) await action(items[index++])
  }))
}

function isSameSubmission(event: OutboxMessage, transfer: Transfer) {
  return event.from === transfer.from && event.to === transfer.to &&
    event.destination === transfer.destination && event.amount === transfer.amount
}

function statusInterval(timestamp: number, now: number) {
  const age = now - timestamp * 1000
  if (age >= 10 * 60_000) return 60_000
  if (age >= 2 * 60_000) return 30_000
  return STATUS_INTERVAL
}

export function useTransferHistory(account: Ref<string>, network: string, chains: string[], outbox?: string) {
  const chainSet = new Set(chains)
  const contract = outbox?.toLowerCase() ?? ''
  const cutoff = ref(historyCutoff())
  const records = shallowReactive(new Map<string, TransferRow>())
  const visibleDuringLoad = shallowReactive(new Set<string>())
  const loading = ref(false)
  const historyError = ref(false)
  const submissions = new Map<string, Transfer>()
  let refreshStatuses: (() => void) | undefined
  const storageKey = (address: string) => 'qkc-xshard-history-v1:' + network + ':' + contract + ':' + address

  // Earlier versions kept submitted hashes after the tab session ended.
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('qkc-xshard-v1:')) localStorage.removeItem(key)
    }
  } catch {
    // Browser storage can be disabled.
  }
  const rows = computed(() => [...records.values()]
    .filter(row => row.transfer.timestamp >= cutoff.value && (!loading.value || visibleDuringLoad.has(row.id)))
    .sort((a, b) => b.transfer.timestamp - a.transfer.timestamp))

  function remember(transfer: Transfer) {
    if (transfer.timestamp < historyCutoff()) return
    const id = transactionKey(transfer)
    const key = storageKey(transfer.from)
    const active = account.value.toLowerCase() === transfer.from && !!refreshStatuses
    const existing = active ? records : loadHistoryRows(key, transfer.from, chainSet, historyCutoff())
    // A scan can discover the event before the wallet returns its transaction hash.
    const discovered = [...existing.values()].find(row => row.message && transactionKey(row.transfer) === id &&
      isSameSubmission(row.message, transfer))
    const previous = discovered ?? existing.get(id)
    const row = previous ? { ...previous, id } : { id, transfer }
    submissions.set(key + ':' + id, transfer)
    saveHistoryRow(key, row)
    if (discovered && discovered.id !== id) {
      removeHistoryRow(key, discovered.id)
      existing.delete(discovered.id)
    }
    if (active) {
      visibleDuringLoad.add(id)
      records.set(id, row)
      refreshStatuses?.()
    }
  }

  watch(() => account.value.toLowerCase(), (address, _previous, onCleanup) => {
    records.clear()
    visibleDuringLoad.clear()
    loading.value = false
    historyError.value = false
    cutoff.value = historyCutoff()
    if (!address || !contract) return
    loading.value = true
    const key = storageKey(address)
    const checkpointKey = (chain: string) => key + ':checkpoint:' + chain
    const history = new Map<string, ShardHistory>()
    const checkedAt = new Map<string, number>()
    const rootCursors = new Map<string, RootProgress>()
    const controller = new AbortController()
    const { signal } = controller
    let historyTimer: ReturnType<typeof setTimeout>
    let statusTimer: ReturnType<typeof setTimeout>
    let refreshing = false
    let runAgain = false
    let firstScanFinished = false

    function commit(row: TransferRow) {
      saveHistoryRow(key, row)
      records.set(row.id, row)
      return row
    }

    function remove(id: string) {
      removeHistoryRow(key, id)
      records.delete(id)
      visibleDuringLoad.delete(id)
      checkedAt.delete(id)
      rootCursors.delete(id)
    }

    for (const [id, row] of loadHistoryRows(key, address, chainSet, cutoff.value)) records.set(id, row)
    for (const [stored, transfer] of submissions) {
      const id = transactionKey(transfer)
      if (transfer.timestamp < cutoff.value) submissions.delete(stored)
      else if (stored === key + ':' + id && !records.has(id)) commit({ id, transfer })
    }
    for (const id of records.keys()) visibleDuringLoad.add(id)
    for (const chain of chains) {
      const checkpoint = loadShardCheckpoint(checkpointKey(chain), address, chain, chainSet)
      if (checkpoint) history.set(chain, checkpoint)
    }

    function acceptEvent(event: OutboxMessage) {
      if (event.timestamp < cutoff.value || !chainSet.has(event.destination)) return
      const local = records.get(transactionKey(event))
      const id = local && isSameSubmission(event, local.transfer) ? local.id : messageKey(event)
      const previous = records.get(id)
      if (previous?.destination?.successful || (previous?.message && messageKey(previous.message) === messageKey(event))) return
      checkedAt.delete(id)
      rootCursors.delete(id)
      return commit({ id, transfer: event, message: event })
    }

    // A checkpoint may contain a discovery made just before the tab was refreshed.
    for (const shard of history.values()) {
      for (const event of shard.messages) acceptEvent(event)
    }

    async function reconcileScan(chain: string, scan: ShardHistory) {
      const previous = history.get(chain)?.tip
      const newlyScanned = (height: bigint) => height <= scan.tip.height && (!previous || height > previous.height)
      const canonicalEvents = new Set(scan.messages.map(messageKey))
      const headers = new Map<bigint, ReturnType<typeof header>>()
      for (const row of [...records.values()]) {
        if (signal.aborted) return
        if (records.get(row.id) !== row) continue
        if (row.transfer.source === chain) {
          const missing = row.message && (scan.reorganized || newlyScanned(row.message.origin.height)) &&
            !canonicalEvents.has(messageKey(row.message))
          if (!missing && !(scan.reorganized && row.sourceFailed)) continue
          remove(row.id)
          if (row.id === transactionKey(row.transfer)) commit({ id: row.id, transfer: row.transfer })
        } else if (row.transfer.destination === chain && row.message) {
          // Receipt polling can see a block before the history scan covers its height.
          const block = row.destination?.block
          const needsVerification = block && (row.updateError || newlyScanned(block.height))
          if (!scan.reorganized && !needsVerification) continue
          if (block && block.height <= scan.tip.height) {
            const canonical = block.height === scan.tip.height ? scan.tip
              : await shareRead(headers, block.height, () => header(chain, block.height, signal).catch(() => null))
            if (signal.aborted || records.get(row.id) !== row) continue
            // Retry only this receipt on the next scan. Other events on this shard are still usable.
            if (!canonical) {
              if (!row.updateError) commit({ ...row, updateError: true })
              continue
            }
            if (canonical.hash === block.hash) {
              if (row.updateError) commit({ ...row, updateError: false })
              continue
            }
          }
          checkedAt.delete(row.id)
          // Replacing the row also invalidates any receipt read that started on the old fork.
          if (row.destination) commit({ ...row, destination: undefined, updateError: false })
          else records.set(row.id, { ...row })
        }
      }
    }

    const pending = (row: TransferRow) => row.transfer.timestamp >= cutoff.value && !row.sourceFailed && !row.destination

    async function checkStatuses() {
      refreshing = true
      runAgain = false
      const publish = firstScanFinished
      cutoff.value = historyCutoff()
      const roots = shareRootReads()

      async function refreshRow(initial: TransferRow) {
        let row = initial
        const current = () => !signal.aborted && records.get(row.id) === row && row.transfer.timestamp >= historyCutoff()
        const now = Date.now()
        const last = checkedAt.get(row.id)
        if (!current() || (last !== undefined && now - last < statusInterval(row.transfer.timestamp, now))) return
        checkedAt.set(row.id, now)
        try {
          if (!row.message) {
            const outcome = await submittedMessage(row.transfer, contract, signal)
            if (!current()) return
            if (!outcome?.message) {
              if (outcome?.failed || row.updateError) commit({ ...row, sourceFailed: outcome?.failed, updateError: false })
              return
            }
            row = commit({ ...row, message: outcome.message, transfer: outcome.message, updateError: false })
          }
          const event = row.message!
          const knownRoot = row.root
          // For newly discovered history, overlap the first receipt read with root discovery.
          const early = !knownRoot && last === undefined && row.id === messageKey(event)
            ? Promise.allSettled([destinationReceipt(event, signal)]) : undefined
          if (!knownRoot) {
            const { canonical, root } = await roots.confirmation(event, rootCursors.get(row.id), signal)
            if (!current()) return
            if (!canonical) {
              remove(row.id)
              if (row.id === transactionKey(event)) commit({ id: row.id, transfer: row.transfer })
              return
            }
            if (root) rootCursors.set(row.id, root)
            if (root?.included) row = commit({ ...row, root: root.block, checking: false, updateError: false })
          }

          const result = early ? (await early)[0] : undefined
          if (!current()) return
          if (result?.status === 'rejected') throw result.reason
          const receipt = result ? result.value : row.root ? await destinationReceipt(event, signal) : null
          if (!current()) return
          // A replaced root can leave the original deposit without a receipt indefinitely.
          if (knownRoot) {
            const block = await roots.block(knownRoot.height.toString(), signal)
            if (!current()) return
            if (!block) throw new Error('Root block temporarily unavailable')
            if (block.hash.toLowerCase() !== knownRoot.hash) {
              rootCursors.delete(row.id)
              commit({ ...row, root: undefined, checking: true, updateError: false })
              return
            }
          }
          const checking = !row.root && (!!receipt || !!row.checking)
          if (receipt && row.root) commit({ ...row, destination: receipt, checking: false, updateError: false })
          else if (row.updateError || checking !== !!row.checking) commit({ ...row, checking, updateError: false })
        } catch {
          if (current() && !row.updateError) commit({ ...row, updateError: true })
        }
      }

      try {
        await eachConcurrent([...records.values()].filter(pending), signal, refreshRow)
      } finally {
        refreshing = false
        if (!signal.aborted) {
          if (publish) loading.value = false
          if (runAgain || [...records.values()].some(pending)) statusTimer = setTimeout(requestStatuses, runAgain ? 0 : STATUS_INTERVAL)
        }
      }
    }

    function requestStatuses() {
      if (signal.aborted) return
      if (refreshing) {
        runAgain = true
        return
      }
      clearTimeout(statusTimer)
      void checkStatuses()
    }

    async function scanHistory() {
      const since = historyCutoff()
      cutoff.value = since
      for (const row of records.values()) {
        if (row.transfer.timestamp < since) remove(row.id)
      }
      let failed = false
      await eachConcurrent(chains, signal, async chain => {
        try {
          const scan = await scanShardHistory(chain, address, contract, since, history.get(chain), signal)
          if (signal.aborted) return
          await reconcileScan(chain, scan)
          if (signal.aborted) return
          let discovered = false
          for (const event of scan.messages) {
            if (acceptEvent(event)) discovered = true
          }
          history.set(chain, scan)
          saveShardCheckpoint(checkpointKey(chain), scan)
          if (!firstScanFinished && !refreshing && discovered) requestStatuses()
        } catch {
          failed = true
        }
      })
      if (signal.aborted) return
      firstScanFinished = true
      historyError.value = failed
      requestStatuses()
      historyTimer = setTimeout(scanHistory, HISTORY_INTERVAL)
    }

    refreshStatuses = requestStatuses
    onCleanup(() => {
      controller.abort()
      clearTimeout(historyTimer)
      clearTimeout(statusTimer)
      refreshStatuses = undefined
    })
    void scanHistory()
  }, { immediate: true, flush: 'sync' })

  return { rows, loading, historyError, remember }
}
</script>

<script setup lang="ts">
import { nextTick, toRef, useTemplateRef } from 'vue'
import { getConfig } from '../config.ts'
import { age, qkcAmount, shortHash, timestamp } from '../lib/format.ts'
import { shardAddressUrl, transferPerspective } from '../lib/transfer-display.ts'
import Icon from './Icon.vue'
import TransferDetails from './TransferDetails.vue'
import TransferDirection from './TransferDirection.vue'

const props = defineProps<{ account: string; walletChecking: boolean }>()
const { network, shards, xShardOutboxAddress } = getConfig()
const { rows, loading, historyError, remember } = useTransferHistory(
  toRef(props, 'account'), network, shards.map(shard => shard.chainId), xShardOutboxAddress,
)
defineExpose({ remember })

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const backButton = useTemplateRef<HTMLButtonElement>('backButton')
const closeButton = useTemplateRef<HTMLButtonElement>('closeButton')
const historyOpened = ref(false)
const selectedId = ref('')
const selected = computed(() => rows.value.find(row => row.id === selectedId.value))
const displayedRows = computed(() => rows.value.map(row => {
  const perspective = transferPerspective(row.transfer, props.account)
  return { row, perspective, addressUrl: shardAddressUrl(shards, perspective.counterpartyChain, perspective.counterparty) }
}))
const initialLoading = computed(() => props.walletChecking || loading.value)
const failed = (row: TransferRow) => row.sourceFailed || row.destination?.successful === false
const tone = (row: TransferRow) => row.updateError ? 'waiting' : failed(row) ? 'failed' : row.destination?.successful ? 'done' : 'waiting'
const statusIcon = (row: TransferRow) => row.updateError ? 'info' : failed(row) ? 'close'
  : row.destination?.successful ? 'check' : 'clock'

function openHistory() {
  if (dialog.value && !dialog.value.open) {
    dialog.value.showModal()
    historyOpened.value = true
  }
}

async function openDetails(id: string) {
  selectedId.value = id
  await nextTick()
  backButton.value?.focus()
}

async function backToHistory() {
  const id = selectedId.value
  selectedId.value = ''
  await nextTick()
  const rows = dialog.value?.querySelectorAll<HTMLButtonElement>('.transfer-row')
  const row = rows && Array.from(rows).find(button => button.dataset.transferId === id)
  const focusTarget = row ?? closeButton.value
  focusTarget?.focus()
}

function resetSelection() {
  if (!dialog.value?.open) selectedId.value = ''
}

function cancel(event: Event) {
  if (!selected.value) return
  event.preventDefault()
  void backToHistory()
}

watch(() => props.account.toLowerCase(), () => {
  if (selectedId.value) void backToHistory()
})
watch(selected, row => {
  if (!row && selectedId.value) void backToHistory()
})
</script>

<template>
  <button class="button history-trigger" type="button" aria-label="History" title="History"
    aria-haspopup="dialog" aria-controls="transfer-history-dialog" :data-nudge="!historyOpened" @click="openHistory">
    <Icon name="history" />
  </button>

  <dialog id="transfer-history-dialog" ref="dialog" class="panel transfer-sheet" aria-labelledby="transfer-sheet-heading"
    @cancel="cancel" @close="resetSelection">
    <header class="sheet-header">
      <button v-if="selected" ref="backButton" class="sheet-icon-button" type="button" aria-label="Back to History" @click="backToHistory">
        <Icon name="left" />
      </button>
      <div class="sheet-heading">
        <h2 id="transfer-sheet-heading">{{ selected ? 'Transfer Progress' : 'History' }}</h2>
        <p v-if="!selected">Last 3 Days</p>
      </div>
      <form method="dialog">
        <button ref="closeButton" class="sheet-icon-button" type="submit" aria-label="Close Transfer History" autofocus><Icon name="close" /></button>
      </form>
    </header>

    <TransferDetails v-if="selected" :row="selected" :account="account" :status="transferStatus(selected)" />

    <div v-else class="history-body">
      <div v-if="initialLoading && !rows.length" class="history-loading" role="status">
        <span class="loading-spinner" aria-hidden="true"></span>
        <span>{{ walletChecking ? 'Checking Wallet Connection…' : 'Loading Transfers and Checking Confirmations…' }}</span>
      </div>
      <div v-else-if="!initialLoading && (!account || !rows.length)"
        class="history-empty" role="status">
        <span class="empty-icon" aria-hidden="true"><Icon :name="historyError ? 'info' : 'history'" /></span>
        <strong>{{ !account ? 'Wallet Not Connected' : historyError ? 'History Temporarily Unavailable' : 'No Recent Transfers' }}</strong>
        <p>{{ !account ? 'Connect MetaMask on the transfer page to view your history.'
          : historyError ? 'We’ll retry the shard checks automatically.' : 'Cross-shard transfers from the last 3 days will appear here.' }}</p>
      </div>
      <p v-if="historyError && rows.length && !initialLoading" class="history-notice" role="status">
        Some shards could not be checked. Retrying automatically.
      </p>
      <ul v-if="rows.length" class="transfer-list">
        <li v-for="{ row, perspective, addressUrl } in displayedRows" :key="row.id">
          <button type="button" class="transfer-row" :data-transfer-id="row.id" @click="openDetails(row.id)">
            <span class="row-route">
              <span class="row-heading">
                <TransferDirection :direction="perspective.direction">{{ perspective.label }}</TransferDirection>
                <span class="row-age" :title="timestamp(String(row.transfer.timestamp))">{{ age(String(row.transfer.timestamp)) }}</span>
              </span>
              <strong><span>{{ row.transfer.source }}</span><Icon name="arrow" /><span>{{ row.transfer.destination }}</span></strong>
            </span>
            <span class="row-amount">
              <strong>{{ qkcAmount(row.transfer.amount).replace(/ QKC$/, '') }}</strong>
              <span class="row-unit">QKC</span>
            </span>
            <span class="row-icon" :data-tone="tone(row)" :title="transferStatus(row)">
              <Icon :name="statusIcon(row)" />
              <span class="sr-only">{{ transferStatus(row) }}</span>
            </span>
          </button>
          <div v-if="perspective.direction !== 'self'" class="row-counterparty">
            <span>{{ perspective.counterpartyLabel }}</span>
            <a v-if="addressUrl" class="mono" :href="addressUrl" :title="perspective.counterparty" target="_blank" rel="noopener noreferrer">
              {{ shortHash(perspective.counterparty, 5) }}<Icon name="external" />
            </a>
            <span v-else class="mono" :title="perspective.counterparty">{{ shortHash(perspective.counterparty, 5) }}</span>
          </div>
        </li>
      </ul>
    </div>
  </dialog>
</template>

<style scoped>
.history-trigger {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 9px;
  color: var(--accent);
}
.history-trigger .icon { width: 16px; height: 16px; }
.history-trigger:hover, .sheet-icon-button:hover { background: var(--tint); }
@media (prefers-reduced-motion: no-preference) {
  .history-trigger[data-nudge="true"]:not(:hover, :focus-visible) .icon {
    transform-origin: center;
    animation: history-nudge 7s ease-in-out 3s infinite;
  }
}
@keyframes history-nudge {
  0%, 9%, 100% { transform: none; }
  1.5% { transform: translateX(-2px) rotate(-14deg); }
  3% { transform: translateX(2px) rotate(12deg); }
  5% { transform: translateX(-1px) rotate(-8deg); }
  7% { transform: rotate(5deg); }
}
.transfer-sheet {
  --transfer-done: color-mix(in srgb, var(--text) 52%, #279568);
  --transfer-failed: color-mix(in srgb, var(--text) 52%, #e25353);
  --sheet-inset: clamp(16px, 4vw, 26px);
  width: min(570px, calc(100% - 24px));
  max-height: min(660px, calc(100dvh - 32px));
  padding: 0;
  border-radius: 18px;
  box-shadow: 0 18px 65px rgb(11 20 32 / 22%);
  color: var(--text);
}
.transfer-sheet[open] { display: flex; flex-direction: column; }
.transfer-sheet::backdrop { background: rgb(14 22 35 / 48%); }
.sheet-header { display: flex; align-items: center; gap: 9px; padding: 17px var(--sheet-inset); border-bottom: 1px solid var(--hairline); }
.sheet-heading { flex: 1; min-width: 0; }
.sheet-heading h2 { margin: 0; color: var(--text); font-size: 17px; line-height: 24px; letter-spacing: -.02em; }
.sheet-heading p { margin: 3px 0 0; color: var(--muted); font-size: 12px; }
.sheet-icon-button {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 10px;
  color: var(--accent);
  background: var(--surface);
}
.sheet-icon-button .icon { width: 17px; height: 17px; }
.history-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.history-body { padding: 6px var(--sheet-inset) 14px; }
.history-body:has(.history-loading) { padding-block: 0; }
.history-empty { display: grid; justify-items: center; gap: 6px; padding: 34px 10px 38px; text-align: center; }
.empty-icon, .row-icon { display: grid; place-items: center; background: var(--tint); color: var(--accent); }
.empty-icon { width: 44px; height: 44px; margin-bottom: 5px; border-radius: 13px; }
.history-empty strong { font-size: 14px; }
.history-empty p { max-width: 260px; margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
.history-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 210px;
  gap: 12px;
  padding: 20px 8px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.loading-spinner {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: history-spin .8s linear infinite;
}
@keyframes history-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .loading-spinner { animation: none; } }
.history-notice { margin: 9px 0 4px; padding: 9px 10px; border-radius: 8px; background: var(--tint); color: var(--muted); font-size: 12px; line-height: 1.5; }
.transfer-list { margin: 0; padding: 0; list-style: none; }
.transfer-list li + li { border-top: 1px solid var(--hairline); }
.transfer-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto) 30px;
  gap: 12px;
  align-items: center;
  width: 100%;
  min-height: 64px;
  padding: 12px 8px 4px;
  border: 0;
  border-radius: 10px;
  color: var(--text);
  background: var(--surface);
  text-align: start;
}
.transfer-row:hover { background: var(--tint); }
.transfer-row:only-child { padding-bottom: 12px; }
.transfer-row:focus-visible { outline-offset: -3px; }
.row-icon { height: 30px; border-radius: 50%; }
.row-icon .icon { width: 15px; height: 15px; }
.row-route { display: grid; min-width: 0; gap: 4px; }
.row-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 8px; }
.row-counterparty { display: flex; flex-wrap: wrap; gap: 2px 5px; padding: 0 8px 12px; color: var(--muted); font-size: 12px; line-height: 18px; }
.row-counterparty a { display: inline-flex; align-items: center; gap: 3px; }
.row-counterparty .icon { width: 12px; height: 12px; }
.row-route strong { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; }
.row-route .icon { width: 12px; height: 12px; color: var(--muted); }
.row-age, .row-unit { color: var(--muted); font-size: 11px; }
.row-amount { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: flex-end; gap: 2px 4px; min-width: 0; text-align: end; overflow-wrap: anywhere; }
.row-amount strong { min-width: 0; font-size: 14px; font-weight: 600; }
.row-icon[data-tone="done"] { color: var(--transfer-done); background: color-mix(in srgb, var(--transfer-done) 10%, var(--surface)); }
.row-icon[data-tone="failed"] { color: var(--transfer-failed); background: color-mix(in srgb, var(--transfer-failed) 10%, var(--surface)); }

@media (max-width: 410px) {
  .transfer-row { grid-template-columns: minmax(0, 1fr) minmax(0, auto) 28px; gap: 8px; padding-inline: 4px; }
  .row-icon { height: 28px; }
  .sheet-header { padding-block: 14px; }
  .row-route strong { gap: 3px; font-size: 12px; }
  .row-counterparty { padding-inline: 4px; }
}
</style>
