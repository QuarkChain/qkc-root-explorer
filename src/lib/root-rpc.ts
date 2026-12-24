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

export class RpcError extends Error {}

export const MAX_ROOT_HEIGHT = 0xffffffffn
export const isHash = (value: string): boolean => /^0x[\da-f]{64}$/i.test(value)
const isQuantity = (value: unknown): value is string => typeof value === 'string' && /^0x(?:0|[1-9a-f][\da-f]*)$/i.test(value)
const isBytes = (value: unknown): value is string => typeof value === 'string' && /^0x(?:[\da-f]{2})*$/i.test(value)

export function blockSelector(input: string): string {
  const value = input.trim()
  if (isHash(value)) return value.toLowerCase()
  if (!/^\d+$/.test(value) || value.length > 10 || BigInt(value) > MAX_ROOT_HEIGHT) {
    throw new Error('Enter a root block number (0–4,294,967,295) or a 0x-prefixed 64-digit hash.')
  }
  return BigInt(value).toString()
}

export function decodeChainId(extraData: string): string | null {
  if (!/^0x[\da-f]{296}$/i.test(extraData)) return null
  const chainId = BigInt(`0x${extraData.slice(10, 74)}`)
  return chainId > 0n ? chainId.toString() : null
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RpcError('Unexpected Root RPC response structure')
  return value as Record<string, unknown>
}

export function parseHeader(value: unknown): RootHeader {
  const header = record(value)
  for (const field of ['version', 'number', 'coinbaseAmount', 'timestamp', 'difficulty', 'totalDifficulty', 'nonce']) {
    if (!isQuantity(header[field])) throw new RpcError(`Invalid Root RPC field: ${field}`)
  }
  for (const field of ['hash', 'parentHash', 'shardHeaderHash', 'mixHash']) {
    if (typeof header[field] !== 'string' || !isHash(header[field])) throw new RpcError(`Invalid Root RPC field: ${field}`)
  }
  if (typeof header.miner !== 'string' || !/^0x[\da-f]{40}$/i.test(header.miner) ||
      !isBytes(header.extraData) || typeof header.signature !== 'string' || !/^0x[\da-f]{130}$/i.test(header.signature) ||
      BigInt(header.number as string) > MAX_ROOT_HEIGHT) throw new RpcError('Invalid Root RPC header fields')
  return header as unknown as RootHeader
}

export function parseBlock(value: unknown): RootBlock {
  const header = parseHeader(value)
  const block = record(value)
  if (!Array.isArray(block.shardBlockHeaders) || !isBytes(block.trackingData) || !isQuantity(block.size)) {
    throw new RpcError('Invalid Root RPC block body')
  }
  for (const entry of block.shardBlockHeaders) {
    const shard = record(entry)
    if (!isQuantity(shard.number) || !isQuantity(shard.timestamp) || typeof shard.hash !== 'string' ||
        !isHash(shard.hash) || !isBytes(shard.extraData)) throw new RpcError('Invalid shard header response')
  }
  return { ...header, shardBlockHeaders: block.shardBlockHeaders as ShardHeader[], trackingData: block.trackingData, size: block.size }
}

export class RootRpc {
  private nextId = 0
  constructor(private readonly url: string) {}

  private async call(method: string, selector: string, signal?: AbortSignal): Promise<unknown> {
    const id = ++this.nextId
    let response: Response
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: [selector] }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new RpcError('Root RPC is unavailable or timed out. Please try again.')
    }
    if (!response.ok) throw new RpcError(`Root RPC request failed (HTTP ${response.status})`)
    let payload: Record<string, unknown>
    try { payload = record(await response.json()) } catch { throw new RpcError('Root RPC returned invalid JSON') }
    if (payload.jsonrpc !== '2.0' || payload.id !== id) throw new RpcError('Unexpected Root RPC response ID or version')
    if (payload.error) {
      const error = record(payload.error)
      throw new RpcError(`Root RPC error ${String(error.code)}: ${String(error.message)}`)
    }
    if (!Object.hasOwn(payload, 'result')) throw new RpcError('Root RPC response has no result')
    return payload.result
  }

  async latest(signal?: AbortSignal): Promise<RootHeader | null> {
    const value = await this.call('root_getHeaderByNumber', 'latest', signal)
    return value === null ? null : parseHeader(value)
  }

  async block(input: string, signal?: AbortSignal): Promise<RootBlock | null> {
    const selector = blockSelector(input)
    const byHash = isHash(selector)
    const value = await this.call(byHash ? 'root_getBlockByHash' : 'root_getBlockByNumber', byHash ? selector : `0x${BigInt(selector).toString(16)}`, signal)
    if (value === null) return null
    const block = parseBlock(value)
    if (byHash ? block.hash.toLowerCase() !== selector : BigInt(block.number).toString() !== selector) {
      throw new RpcError('Root RPC returned a different block than requested')
    }
    return block
  }

  async page(from: bigint, count: number, signal?: AbortSignal): Promise<RootBlock[]> {
    if (from < 0n || from > MAX_ROOT_HEIGHT || !Number.isInteger(count) || count < 1 || count > 20) throw new RpcError('Invalid block page')
    const blocks: RootBlock[] = []
    for (let offset = 0; offset < count && from - BigInt(offset) >= 0n; offset += 4) {
      const heights = Array.from({ length: Math.min(4, count - offset, Number(from - BigInt(offset) + 1n)) }, (_, index) => from - BigInt(offset + index))
      const results = await Promise.all(heights.map((height) => this.block(height.toString(), signal)))
      if (results.some((block) => !block)) throw new RpcError('A block in this page is unavailable. Refresh to query the current chain.')
      blocks.push(...results as RootBlock[])
    }
    if (blocks.some((block, index) => index > 0 && blocks[index - 1]!.parentHash.toLowerCase() !== block.hash.toLowerCase())) {
      throw new RpcError('The root chain changed while loading this page. Please refresh.')
    }
    return blocks
  }
}
