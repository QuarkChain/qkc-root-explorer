import { AbiCoder, encodeRlp, id, keccak256, toBeHex, zeroPadValue } from 'ethers'
import { decodeChainId, isHash, rootRpc, type RootBlock, type RootRpc } from './root-rpc.ts'

export const HISTORY_SECONDS = 3 * 24 * 60 * 60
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

export interface BlockPosition {
  height: bigint
  hash: string
}

interface ShardHeader extends BlockPosition {
  timestamp: number
  previousRoot: string
}

export interface Receipt {
  block: BlockPosition
  successful: boolean
}

export interface OutboxMessage extends Transfer {
  origin: ShardHeader
  logIndex: bigint
  depositHash: string
}

export interface ShardHistory {
  tip: BlockPosition
  since: number
  messages: OutboxMessage[]
  reorganized?: boolean
}

export interface RootProgress {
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
  const response = await fetch('/shards/' + chain + '/rpc', {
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

export const transactionKey = (transfer: Transfer): string => transfer.source + ':' + transfer.hash
export const messageKey = (event: OutboxMessage): string => event.source + ':' + event.origin.hash + ':' + event.logIndex

export async function submittedMessage(transfer: Transfer, outbox: string, signal: AbortSignal) {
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

export function historyCutoff() {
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

export async function destinationReceipt(event: OutboxMessage, signal: AbortSignal): Promise<Receipt | null> {
  const result = await receipt(event.destination, event.depositHash, signal)
  if (!result) return null
  if (result.type !== '0x7e') throw new Error('Unexpected deposit receipt type')
  return { block: result.block, successful: result.successful }
}

export function parseTransfer(value: unknown, chains: ReadonlySet<string>): Transfer | null {
  if (!value || typeof value !== 'object') return null
  const { source, destination, hash, from, to, amount, timestamp } = value as Partial<Transfer>
  if (typeof source !== 'string' || typeof destination !== 'string' || source === destination ||
      !chains.has(source) || !chains.has(destination) || typeof hash !== 'string' || !isHash(hash) ||
      typeof from !== 'string' || !ADDRESS.test(from) || typeof to !== 'string' || !ADDRESS.test(to) ||
      typeof amount !== 'string' || !/^\d{1,78}$/.test(amount) || BigInt(amount) >= 2n ** 256n ||
      typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp < 0) return null
  return { source, destination, hash: hash.toLowerCase(), from: from.toLowerCase(), to: to.toLowerCase(), amount, timestamp }
}

export function readSubmission(raw: string, account: string, chains: ReadonlySet<string>): Transfer | null {
  try {
    const transfer = parseTransfer(JSON.parse(raw), chains)
    return transfer?.from === account ? transfer : null
  } catch {
    return null
  }
}
