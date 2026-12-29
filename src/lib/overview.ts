import { decodeChainId, isHash } from './root-rpc.ts'
import { integer } from './format.ts'

const pacific = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
})

export function localTime(timestamp: string) {
  const parts = Object.fromEntries(pacific.formatToParts(Number(BigInt(timestamp)) * 1000)
    .map(({ type, value }) => [type, value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${parts.timeZoneName}`
}

const units = ['', 'k', 'M', 'G', 'T', 'P', 'E']

export function difficulty(value: bigint | string) {
  const n = BigInt(value)
  if (n < 1000n) return integer(n)
  let unit = 1
  let scale = 1000n
  while (unit < units.length - 1 && n >= scale * 1000n) {
    scale *= 1000n
    unit++
  }
  const milli = (n * 1000n + scale / 2n) / scale
  return `${integer(milli / 1000n)}.${String(milli % 1000n).padStart(3, '0')} ${units[unit]}`
}

// Potential seal difficulty for an eligible miner, following poswshard.DiscountDifficulty.
export function discountedDifficulty(base: bigint, divider: number) {
  const discounted = base / BigInt(divider)
  return discounted > 0n ? discounted : 1n
}

export function interval(time: string, parent?: string) {
  if (!parent || BigInt(time) < BigInt(parent)) return '—'
  return (BigInt(time) - BigInt(parent)) + ' sec'
}

async function json(path: string, signal: AbortSignal, body?: object) {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new Error('Shard data unavailable')
  return response.json()
}

async function shardQuantity(chain: string, method: string, params: string[], signal: AbortSignal): Promise<bigint> {
  const { result } = await json('/shards/' + chain + '/rpc', signal, {
    jsonrpc: '2.0', id: 1, method, params,
  })
  if (typeof result !== 'string' || !/^0x[0-9a-f]+$/i.test(result)) throw new Error('Invalid shard RPC response')
  return BigInt(result)
}

export function shardBalance(chain: string, address: string, signal: AbortSignal): Promise<bigint> {
  return shardQuantity(chain, 'eth_getBalance', [address, 'latest'], signal)
}

export function shardGasPrice(chain: string, signal: AbortSignal): Promise<bigint> {
  return shardQuantity(chain, 'eth_gasPrice', [], signal)
}

async function shardHead(path: string, chain: string, signal: AbortSignal) {
  const header = async (method: string, selector: string) => {
    const { result } = await json(path + '/rpc', signal, { jsonrpc: '2.0', id: 1, method, params: [selector] })
    if (!result || decodeChainId(result.extraData) !== chain || !isHash(result.mixHash) ||
        !/^0x[0-9a-f]{40}$/i.test(result.miner)) throw new Error('Invalid shard header')
    return result
  }
  const head = await header('eth_getHeaderByNumber', 'latest').catch(() => {
    signal.throwIfAborted()
    return header('eth_getHeaderByNumber', 'latest')
  })
  const parent = BigInt(head.number) > 0n
    ? await header('eth_getHeaderByHash', head.parentHash).catch(() => null) : null
  // QKC post-Merge headers store PoW difficulty in MixDigest.
  return {
    height: BigInt(head.number), miner: String(head.miner), difficulty: BigInt(head.mixHash),
    time: localTime(head.timestamp), elapsed: interval(head.timestamp, parent?.timestamp),
  }
}

export async function shardStats(chain: string, signal: AbortSignal) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(13500)])
  const path = '/shards/' + chain
  const [head, pending] = await Promise.all([
    shardHead(path, chain, signal).catch(() => null),
    json(path + '/pending', signal).then(page => String(page.items.length) + (page.next_page_params ? '+' : '')).catch(() => '—'),
  ])
  return { head, pending }
}
