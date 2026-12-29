import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import vue from '@vitejs/plugin-vue'
import testnetConfig from './config/testnet-config.json'
import mainnetConfig from './config/mainnet-config.json'
import { parseConfig } from './src/config.ts'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'EXPLORER_NETWORK')
  const network = env.EXPLORER_NETWORK ?? 'testnet'
  if (network !== 'testnet' && network !== 'mainnet') {
    throw new Error('EXPLORER_NETWORK must be testnet or mainnet')
  }

  const { name, shards, rootRpcUpstream, xShardOutboxAddress } = parseConfig(network === 'mainnet' ? mainnetConfig : testnetConfig)
  const displayName = name || (network === 'mainnet' ? 'QKC Mainnet' : 'QKC Testnet')

  const proxy: Record<string, ProxyOptions> = rootRpcUpstream ? {
    '/rpc': {
      target: rootRpcUpstream,
      changeOrigin: true,
      // The upstream node serves JSON-RPC at /.
      rewrite: () => '/',
    },
  } : {}

  const ports: Record<string, number> = network === 'testnet' ? testnetConfig.shardRpcPorts : mainnetConfig.shardRpcPorts
  for (const { chainId, explorerUrl } of shards) {
    const prefix = '^/shards/' + chainId
    if (ports[chainId]) {
      const target = new URL(rootRpcUpstream)
      target.port = String(ports[chainId])
      proxy[prefix + '/rpc$'] = { target: target.origin, changeOrigin: true, rewrite: () => '/' }
    }
    proxy[prefix + '/pending$'] = {
      target: explorerUrl,
      changeOrigin: true,
      rewrite: () => '/api/v2/transactions?filter=pending',
    }
  }

  return {
    plugins: [vue()],
    define: {
      __EXPLORER_CONFIG__: JSON.stringify({ network, name: displayName, shards, xShardOutboxAddress }),
    },
    server: {
      proxy,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/config/*-config.json'] },
    },
    preview: { proxy },
  }
})
