import { endpoints } from './endpoints.ts'

// Keep JSON-RPC quantities as hex strings to preserve integer precision.
export interface RootHeader {
  version: string
  number: string
  hash: string
  parentHash: string
  shardHeaderHash: string
  miner: string
  coinbaseAmount: string
  timestamp: string
  difficulty: string
  totalDifficulty: string
  extraData: string
  nonce: string
  mixHash: string
  signature: string
}

export interface ShardHeader {
  number: string
  hash: string
  timestamp: string
  extraData: string
  miner?: string
  // QKC shard headers encode the base PoW difficulty in mixHash.
  mixHash?: string
}

export interface RootBlock extends RootHeader {
  shardBlockHeaders: ShardHeader[]
  trackingData: string
  size: string
}

interface RpcRequest {
  jsonrpc: '2.0'
  id: number
  method: string
  params: [string]
}

export class RpcError extends Error {}

class TransientRpcError extends RpcError {}

function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const finish = () => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }
    const timer = setTimeout(finish, milliseconds)
    const abort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

const REQUEST_TIMEOUT_MS = 12_000
const MAX_PAGE_SIZE = 20
const PAGE_BATCH_SIZE = 10

export const MAX_ROOT_HEIGHT = 0xffffffffn

const HASH_PATTERN = /^0x[\da-f]{64}$/i
const DECIMAL_PATTERN = /^\d+$/

export const isHash = (value: string): boolean => HASH_PATTERN.test(value)

export function blockSelector(input: string): string {
  const value = input.trim()
  if (isHash(value)) return value.toLowerCase()
  if (!DECIMAL_PATTERN.test(value) || value.length > 10 || BigInt(value) > MAX_ROOT_HEIGHT) {
    throw new Error('Enter a block number like 123 or paste a block hash.')
  }
  return BigInt(value).toString()
}

// In the 148-byte shard extraData, the 32-byte EVM chain ID follows a 4-byte prefix.
export function decodeChainId(extraData: string): string | null {
  if (!/^0x[\da-f]{296}$/i.test(extraData)) return null
  const chainId = BigInt(`0x${extraData.slice(10, 74)}`)
  return chainId > 0n ? chainId.toString() : null
}

const isQuantity = (value: unknown): value is string =>
  typeof value === 'string' && /^0x(?:0|[1-9a-f][\da-f]*)$/i.test(value)

const isBytes = (value: unknown): value is string =>
  typeof value === 'string' && /^0x(?:[\da-f]{2})*$/i.test(value)

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RpcError('Unexpected Root RPC response structure')
  }
  return value as Record<string, unknown>
}

export function parseHeader(value: unknown): RootHeader {
  const header = asRecord(value)

  const quantityFields = ['version', 'number', 'coinbaseAmount', 'timestamp', 'difficulty', 'totalDifficulty', 'nonce']
  for (const field of quantityFields) {
    if (!isQuantity(header[field])) throw new RpcError(`Invalid Root RPC field: ${field}`)
  }

  const hashFields = ['hash', 'parentHash', 'shardHeaderHash', 'mixHash']
  for (const field of hashFields) {
    if (typeof header[field] !== 'string' || !isHash(header[field])) {
      throw new RpcError(`Invalid Root RPC field: ${field}`)
    }
  }

  if (
    typeof header.miner !== 'string' ||
    !/^0x[\da-f]{40}$/i.test(header.miner) ||
    !isBytes(header.extraData) ||
    typeof header.signature !== 'string' ||
    !/^0x[\da-f]{130}$/i.test(header.signature) ||
    BigInt(header.number as string) > MAX_ROOT_HEIGHT
  ) {
    throw new RpcError('Invalid Root RPC header fields')
  }

  return header as unknown as RootHeader
}

export function parseBlock(value: unknown): RootBlock {
  const header = parseHeader(value)
  const block = asRecord(value)

  if (!Array.isArray(block.shardBlockHeaders) || !isBytes(block.trackingData) || !isQuantity(block.size)) {
    throw new RpcError('Invalid Root RPC block body')
  }
  for (const entry of block.shardBlockHeaders) {
    const shard = asRecord(entry)
    if (
      !isQuantity(shard.number) ||
      !isQuantity(shard.timestamp) ||
      typeof shard.hash !== 'string' ||
      !isHash(shard.hash) ||
      (shard.mixHash != null && (typeof shard.mixHash !== 'string' || !isHash(shard.mixHash))) ||
      (shard.miner != null && (typeof shard.miner !== 'string' || !/^0x[\da-f]{40}$/i.test(shard.miner))) ||
      !isBytes(shard.extraData)
    ) {
      throw new RpcError('Invalid shard header response')
    }
  }

  return {
    ...header,
    shardBlockHeaders: block.shardBlockHeaders as RootBlock['shardBlockHeaders'],
    trackingData: block.trackingData,
    size: block.size,
  }
}

function rpcResult(value: unknown, id: number): unknown {
  const payload = asRecord(value)
  if (payload.jsonrpc !== '2.0' || payload.id !== id) {
    throw new RpcError('Unexpected Root RPC response ID or version')
  }
  if (payload.error) {
    const error = asRecord(payload.error)
    throw new RpcError(`Root RPC error ${String(error.code)}: ${String(error.message)}`)
  }
  if (!Object.hasOwn(payload, 'result')) throw new RpcError('Root RPC response has no result')
  return payload.result
}

function parseRequestedBlock(value: unknown, selector: string): RootBlock | null {
  if (value === null) return null

  const block = parseBlock(value)
  const matches = isHash(selector)
    ? block.hash.toLowerCase() === selector
    : BigInt(block.number).toString() === selector
  if (!matches) throw new RpcError('Root RPC returned a different block than requested')
  return block
}

export class RootRpc {
  private nextId = 0
  private readonly url: string
  private readonly blocks = new Map<string, { block: RootBlock; updatedAt: number }>()
  private head: { value: RootHeader | null; updatedAt: number } | undefined

  private cachedBlock(selector: string): RootBlock | undefined {
    const cached = this.blocks.get(selector)
    return cached && Date.now() - cached.updatedAt < (isHash(selector) ? 300_000 : 10_000)
      ? cached.block : undefined
  }

  private remember(block: RootBlock, canonical: boolean): void {
    const keys = [block.hash.toLowerCase()]
    if (canonical) keys.push(BigInt(block.number).toString())
    for (const key of keys) {
      if (this.blocks.get(key)?.block === block) continue
      this.blocks.delete(key)
      this.blocks.set(key, { block, updatedAt: Date.now() })
    }
    while (this.blocks.size > 400) this.blocks.delete(this.blocks.keys().next().value!)
  }

  constructor(url: string) {
    this.url = url
  }

  private request(method: string, selector: string): RpcRequest {
    return { jsonrpc: '2.0', id: ++this.nextId, method, params: [selector] }
  }

  private blockRequest(selector: string): RpcRequest {
    if (isHash(selector)) return this.request('root_getBlockByHash', selector)
    return this.request('root_getBlockByNumber', `0x${BigInt(selector).toString(16)}`)
  }

  private async post(body: RpcRequest | RpcRequest[], signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      for (let attempt = 0; ; attempt++) {
        combinedSignal.throwIfAborted()
        try {
          return await this.postOnce(body, combinedSignal)
        } catch (error) {
          if (combinedSignal.aborted || !(error instanceof TransientRpcError) || attempt >= 2) throw error
          await pause(400 * 2 ** attempt + Math.random() * 200, combinedSignal)
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error
      if (timeout.aborted) throw new RpcError('The root node response timed out.')
      throw error
    }
  }

  private async postOnce(body: RpcRequest | RpcRequest[], signal: AbortSignal): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new TransientRpcError('The root node is temporarily unreachable.')
    }

    if (!response.ok) {
      const ErrorType = [408, 429, 500, 502, 503, 504].includes(response.status) ? TransientRpcError : RpcError
      throw new ErrorType(`Root RPC request failed (HTTP ${response.status})`)
    }

    try {
      return await response.json()
    } catch (error) {
      if (signal?.aborted) throw error
      throw new RpcError('Root RPC returned invalid JSON')
    }
  }

  private async call(request: RpcRequest, signal?: AbortSignal): Promise<unknown> {
    return rpcResult(await this.post(request, signal), request.id)
  }

  private async batch(requests: RpcRequest[], signal?: AbortSignal): Promise<unknown[]> {
    const payload = await this.post(requests, signal)
    if (!Array.isArray(payload) || payload.length !== requests.length) {
      throw new RpcError('Unexpected Root RPC batch response')
    }

    // Match by ID because a batch response can arrive in any order.
    const replies = new Map(payload.map((entry: unknown) => {
      const reply = asRecord(entry)
      return [reply.id, reply]
    }))
    return requests.map(({ id }) => {
      const reply = replies.get(id)
      if (!reply) throw new RpcError('Missing Root RPC batch response ID')
      return rpcResult(reply, id)
    })
  }

  async latest(signal?: AbortSignal): Promise<RootHeader | null> {
    signal?.throwIfAborted()
    if (this.head && Date.now() - this.head.updatedAt < 10_000) return this.head.value
    const value = await this.call(this.request('root_getHeaderByNumber', 'latest'), signal)
    const header = value === null ? null : parseHeader(value)
    this.head = { value: header, updatedAt: Date.now() }
    return header
  }

  async block(input: string, signal?: AbortSignal): Promise<RootBlock | null> {
    const selector = blockSelector(input)
    signal?.throwIfAborted()
    const cached = this.cachedBlock(selector)
    if (cached) return cached
    const value = await this.call(this.blockRequest(selector), signal)
    const block = parseRequestedBlock(value, selector)
    if (block) this.remember(block, !isHash(selector))
    return block
  }

  async page(from: bigint, count: number, signal?: AbortSignal): Promise<RootBlock[]> {
    if (from < 0n || from > MAX_ROOT_HEIGHT || !Number.isInteger(count) || count < 1 || count > MAX_PAGE_SIZE) {
      throw new RpcError('Invalid block page')
    }

    return this.loadPage(from, count, true, signal)
  }

  private async loadPage(from: bigint, count: number, useCache: boolean, signal?: AbortSignal): Promise<RootBlock[]> {
    const blocks: RootBlock[] = []
    const pageLength = Math.min(count, Number(from + 1n))
    for (let offset = 0; offset < pageLength; offset += PAGE_BATCH_SIZE) {
      const selectors = Array.from(
        { length: Math.min(PAGE_BATCH_SIZE, pageLength - offset) },
        (_, index) => (from - BigInt(offset + index)).toString(),
      )
      signal?.throwIfAborted()
      const cached = selectors.map((selector) => useCache ? this.cachedBlock(selector) : undefined)
      const missing = selectors.filter((_, index) => !cached[index])
      const results = missing.length ? await this.batch(missing.map((selector) => this.blockRequest(selector)), signal) : []
      let resultIndex = 0
      for (const [index, selector] of selectors.entries()) {
        const block = cached[index] ?? parseRequestedBlock(results[resultIndex++], selector)
        if (!block) {
          throw new RpcError('A block in this page is unavailable. Refresh to query the current chain.')
        }
        blocks.push(block)
      }
    }

    // Check that the batch returned consecutive blocks from the same branch.
    const hasGap = blocks.some((block, index) => {
      const child = blocks[index - 1]
      return child !== undefined && child.parentHash.toLowerCase() !== block.hash.toLowerCase()
    })
    if (hasGap) {
      for (const block of blocks) this.blocks.delete(BigInt(block.number).toString())
      if (useCache) return this.loadPage(from, count, false, signal)
      throw new RpcError('The root chain changed while loading this page. Please refresh.')
    }
    for (const block of blocks) this.remember(block, true)
    return blocks
  }
}

export const rootRpc = new RootRpc(endpoints.root)
