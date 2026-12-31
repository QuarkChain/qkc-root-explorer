export interface PoSWConfig {
  enabled: boolean
  windowSize: number
  divider: number
  baseStakeQkc: string
}

interface ShardConfig {
  posw?: PoSWConfig
  chainId: string
  name: string
  explorerUrl: string
  rpcUrl?: string
  enabled: boolean
  sortOrder: number
}

interface NetworkConfig {
  name: string
  publicRootRpcUrl?: string
  xShardOutboxAddress?: string
  shards: ShardConfig[]
}

interface ExplorerConfig extends NetworkConfig {
  network: 'testnet' | 'mainnet'
}

declare const __EXPLORER_CONFIG__: ExplorerConfig

export function getConfig(): ExplorerConfig {
  return __EXPLORER_CONFIG__
}

const CHAIN_ID_LIMIT = 2n ** 256n
const DECIMAL_CHAIN_ID_PATTERN = /^[1-9]\d*$/

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid configuration object')
  }
  return value as Record<string, unknown>
}

function asText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid configuration: ${field}`)
  }
  return value
}

function asExplorerUrl(value: unknown): string {
  const url = new URL(asText(value, 'explorerUrl'))
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Explorer URL must be an HTTP(S) URL without credentials, query or fragment')
  }
  return url.href.replace(/\/$/, '')
}

function parsePoSW(value: unknown): PoSWConfig | undefined {
  if (value === undefined) return undefined
  const { enabled, windowSize, divider, baseStakeQkc } = asObject(value)
  if (typeof enabled !== 'boolean' || typeof windowSize !== 'number' ||
      !Number.isSafeInteger(windowSize) || windowSize < 1 || typeof divider !== 'number' ||
      !Number.isSafeInteger(divider) || divider < 1 || typeof baseStakeQkc !== 'string' ||
      !/^\d+$/.test(baseStakeQkc)) throw new Error('Invalid shard PoSW settings')
  return { enabled, windowSize, divider, baseStakeQkc }
}

function parseShards(value: unknown): ShardConfig[] {
  if (!Array.isArray(value)) throw new Error('Invalid shards configuration')

  const chainIds = new Set<string>()
  return value
    .map((entry, index): ShardConfig => {
      const shard = asObject(entry)
      const chainId = asText(shard.chainId, 'chainId')
      if (!DECIMAL_CHAIN_ID_PATTERN.test(chainId) || BigInt(chainId) >= CHAIN_ID_LIMIT || chainIds.has(chainId)) {
        throw new Error('Invalid or duplicate shard Chain ID; use decimal strings')
      }
      chainIds.add(chainId)

      const enabled = shard.enabled === undefined ? true : shard.enabled
      const sortOrder = shard.sortOrder === undefined ? index : shard.sortOrder
      if (
        typeof enabled !== 'boolean' ||
        typeof sortOrder !== 'number' ||
        !Number.isSafeInteger(sortOrder) ||
        sortOrder < 0
      ) {
        throw new Error('Invalid shard enabled or sortOrder configuration')
      }

      return {
        chainId,
        posw: parsePoSW(shard.posw),
        name: asText(shard.name, 'shard name'),
        explorerUrl: asExplorerUrl(shard.explorerUrl),
        enabled,
        sortOrder,
      }
    })
    .filter((shard) => shard.enabled)
    .sort((first, second) => first.sortOrder - second.sortOrder)
}

function publicRpcUrl(value: unknown, label: string) {
  const url = new URL(asText(value, label))
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(label + ' must be an HTTP(S) URL without credentials, query or fragment')
  }
  return url.href
}

export function parseConfig(value: unknown): NetworkConfig & { rootRpcUpstream: string } {
  const { name, shards, publicRootRpcUrl, rootRpcUpstream = publicRootRpcUrl, shardRpcUpstreams, xShardOutboxAddress } = asObject(value)
  if (typeof name !== 'string' || typeof rootRpcUpstream !== 'string') {
    throw new Error('The network name and RPC upstream must be strings')
  }

  if (xShardOutboxAddress !== undefined && (typeof xShardOutboxAddress !== 'string' ||
      !/^0x[\da-f]{40}$/i.test(xShardOutboxAddress) || BigInt(xShardOutboxAddress) === 0n)) {
    throw new Error('Invalid cross-shard outbox address')
  }
  const upstreams = shardRpcUpstreams === undefined ? {} : asObject(shardRpcUpstreams)
  const configuredShards = parseShards(shards).map(shard => {
    const upstream = upstreams[shard.chainId]
    if (upstream === undefined) return shard
    return { ...shard, rpcUrl: publicRpcUrl(upstream, 'Shard RPC URL') }
  })
  if (publicRootRpcUrl !== undefined && configuredShards.some(shard => !shard.rpcUrl)) {
    throw new Error('Direct requests require a public RPC URL for every enabled shard')
  }
  return {
    name: name.trim(), xShardOutboxAddress, rootRpcUpstream: rootRpcUpstream.trim(), shards: configuredShards,
    publicRootRpcUrl: publicRootRpcUrl === undefined ? undefined : publicRpcUrl(publicRootRpcUrl, 'Root RPC URL'),
  }
}
