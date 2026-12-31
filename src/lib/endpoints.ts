import { getConfig } from '../config.ts'

declare const __EXPLORER_BUILD__: boolean

export function createEndpoints(config?: Pick<ReturnType<typeof getConfig>, 'publicRootRpcUrl' | 'shards'>) {
  if (!config?.publicRootRpcUrl) {
    return {
      root: '/rpc',
      shard: (chain: string) => '/shards/' + chain + '/rpc',
      pending: (chain: string) => '/shards/' + chain + '/pending',
    }
  }
  const { shards } = config
  function shard(chain: string) {
    const entry = shards.find(item => item.chainId === chain)
    if (!entry?.rpcUrl) throw new Error('Missing public RPC URL for shard ' + chain)
    return { rpcUrl: entry.rpcUrl, explorerUrl: entry.explorerUrl }
  }
  return {
    root: config.publicRootRpcUrl,
    shard: (chain: string) => shard(chain).rpcUrl,
    pending: (chain: string) => shard(chain).explorerUrl + '/api/v2/transactions?filter=pending',
  }
}

// The build command determines deployment behavior even if the shell overrides NODE_ENV.
const built = typeof __EXPLORER_BUILD__ !== 'undefined' && __EXPLORER_BUILD__
export const endpoints = createEndpoints(built ? getConfig() : undefined)
