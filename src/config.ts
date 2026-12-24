import { inject, type InjectionKey } from 'vue'

export interface ShardConfig {
  chainId: string
  shardId?: string
  name: string
  explorerUrl: string
  enabled: boolean
  sortOrder: number
}

export interface NetworkConfig {
  id: string
  name: string
  rootRpcUrl: string
  rootExplorerUrl: string
  shards: ShardConfig[]
}

export interface ExplorerConfig {
  defaultNetwork: string
  networks: NetworkConfig[]
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid configuration object')
  return value as Record<string, unknown>
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid configuration: ${field}`)
  return value
}

function explorerUrl(value: unknown): string {
  const url = new URL(text(value, 'explorerUrl'))
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Explorer URL must be an HTTP(S) URL without credentials, query or fragment')
  }
  return url.href.replace(/\/$/, '')
}

export function parseConfig(value: unknown): ExplorerConfig {
  const config = object(value)
  if (!Array.isArray(config.networks) || !config.networks.length) throw new Error('No networks configured')
  const networkIds = new Set<string>()
  const networks = config.networks.map((entry): NetworkConfig => {
    const network = object(entry)
    const id = text(network.id, 'network id')
    if (!/^[a-z0-9-]+$/.test(id) || networkIds.has(id)) throw new Error('Invalid or duplicate network id')
    networkIds.add(id)
    const rootRpcUrl = text(network.rootRpcUrl, 'rootRpcUrl')
    if (!/^\/[a-zA-Z0-9/_-]+$/.test(rootRpcUrl) || rootRpcUrl.startsWith('//')) {
      throw new Error('Root RPC URL must be a same-origin absolute path')
    }
    if (!Array.isArray(network.shards)) throw new Error('Invalid shards configuration')
    const chainIds = new Set<string>()
    const shards = network.shards.map((entry, index): ShardConfig => {
      const shard = object(entry)
      const chainId = text(shard.chainId, 'chainId')
      if (!/^[1-9]\d*$/.test(chainId) || BigInt(chainId) >= 2n ** 256n || chainIds.has(chainId)) {
        throw new Error('Invalid or duplicate shard Chain ID; use decimal strings')
      }
      chainIds.add(chainId)
      const shardId = shard.shardId === undefined ? undefined : text(shard.shardId, 'shardId')
      const enabled = shard.enabled === undefined ? true : shard.enabled
      const sortOrder = shard.sortOrder === undefined ? index : shard.sortOrder
      if (typeof enabled !== 'boolean' || typeof sortOrder !== 'number' || !Number.isSafeInteger(sortOrder) || sortOrder < 0) {
        throw new Error('Invalid shard enabled or sortOrder configuration')
      }
      return { chainId, shardId, name: text(shard.name, 'shard name'), explorerUrl: explorerUrl(shard.explorerUrl), enabled, sortOrder }
    }).filter((shard) => shard.enabled).sort((first, second) => first.sortOrder - second.sortOrder)
    return { id, name: text(network.name, 'network name'), rootRpcUrl, rootExplorerUrl: explorerUrl(network.rootExplorerUrl), shards }
  })
  const defaultNetwork = text(config.defaultNetwork, 'defaultNetwork')
  if (!networkIds.has(defaultNetwork)) throw new Error('Default network does not exist')
  return { defaultNetwork, networks }
}

export async function loadConfig(): Promise<ExplorerConfig> {
  const response = await fetch('/config.json', { cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error(`Configuration request failed (HTTP ${response.status})`)
  return parseConfig(await response.json())
}

export const configKey: InjectionKey<ExplorerConfig> = Symbol('config')

export function useConfig(): ExplorerConfig {
  const config = inject(configKey)
  if (!config) throw new Error('Explorer configuration is unavailable')
  return config
}

export function shardBlockUrl(network: NetworkConfig, chainId: string | null, hash: string): string | null {
  const shard = network.shards.find((entry) => entry.chainId === chainId)
  return shard && /^0x[\da-f]{64}$/i.test(hash) ? `${shard.explorerUrl}/block/${hash}` : null
}
