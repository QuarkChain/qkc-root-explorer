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

export function difficulty(value: string) {
  const n = BigInt(value)
  if (n < 1_000_000_000n) return integer(n)
  const milli = (n + 500_000n) / 1_000_000n
  return `${integer(milli / 1000n)}.${String(milli % 1000n).padStart(3, '0')} G`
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

async function shardHead(path: string, chain: string, signal: AbortSignal) {
  const header = async (method: string, selector: string) => {
    const { result } = await json(path + '/rpc', signal, { jsonrpc: '2.0', id: 1, method, params: [selector] })
    if (!result || decodeChainId(result.extraData) !== chain || !isHash(result.mixHash) ||
        !/^0x[0-9a-f]{40}$/i.test(result.miner)) throw new Error('Invalid shard header')
    return result
  }
  const head = await header('eth_getHeaderByNumber', 'latest')
  const parent = BigInt(head.number) > 0n
    ? await header('eth_getHeaderByHash', head.parentHash).catch(() => null) : null
  // QKC post-Merge headers store PoW difficulty in MixDigest.
  return {
    height: BigInt(head.number), miner: String(head.miner), diff: difficulty(head.mixHash),
    time: localTime(head.timestamp), elapsed: interval(head.timestamp, parent?.timestamp),
  }
}

export async function shardStats(chain: string, signal: AbortSignal) {
  const path = '/shards/' + chain
  const [head, pending] = await Promise.all([
    shardHead(path, chain, signal).catch(() => null),
    json(path + '/pending', signal).then(page => String(page.items.length) + (page.next_page_params ? '+' : '')).catch(() => '—'),
  ])
  return { head, pending }
}
