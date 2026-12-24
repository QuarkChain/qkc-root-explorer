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

    let response: Response
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: combinedSignal,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new RpcError('Root RPC is unavailable or timed out. Please try again.')
    }

    if (!response.ok) throw new RpcError(`Root RPC request failed (HTTP ${response.status})`)

    try {
      return await response.json()
    } catch (error) {
      if (signal?.aborted) throw error
      if (timeout.aborted) throw new RpcError('Root RPC response timed out. Please try again.')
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
    const value = await this.call(this.request('root_getHeaderByNumber', 'latest'), signal)
    return value === null ? null : parseHeader(value)
  }

  async block(input: string, signal?: AbortSignal): Promise<RootBlock | null> {
    const selector = blockSelector(input)
    const value = await this.call(this.blockRequest(selector), signal)
    return parseRequestedBlock(value, selector)
  }

  async page(from: bigint, count: number, signal?: AbortSignal): Promise<RootBlock[]> {
    if (from < 0n || from > MAX_ROOT_HEIGHT || !Number.isInteger(count) || count < 1 || count > MAX_PAGE_SIZE) {
      throw new RpcError('Invalid block page')
    }

    const blocks: RootBlock[] = []
    const pageLength = Math.min(count, Number(from + 1n))
    for (let offset = 0; offset < pageLength; offset += PAGE_BATCH_SIZE) {
      const selectors = Array.from(
        { length: Math.min(PAGE_BATCH_SIZE, pageLength - offset) },
        (_, index) => (from - BigInt(offset + index)).toString(),
      )
      const results = await this.batch(selectors.map((selector) => this.blockRequest(selector)), signal)
      for (const [index, selector] of selectors.entries()) {
        const block = parseRequestedBlock(results[index], selector)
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
      throw new RpcError('The root chain changed while loading this page. Please refresh.')
    }
    return blocks
  }
}

export const rootRpc = new RootRpc('/rpc')
