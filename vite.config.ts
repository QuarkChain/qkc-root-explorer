import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import vue from '@vitejs/plugin-vue'
import testnetConfig from './config/testnet-config.json'
import mainnetConfig from './config/mainnet-config.json'
import { parseConfig } from './src/config.ts'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'EXPLORER_NETWORK')
  const network = env.EXPLORER_NETWORK ?? 'testnet'
  if (network !== 'testnet' && network !== 'mainnet') {
    throw new Error('EXPLORER_NETWORK must be testnet or mainnet')
  }

  const { name, shards, rootRpcUpstream, publicRootRpcUrl, xShardOutboxAddress } = parseConfig(network === 'mainnet' ? mainnetConfig : testnetConfig)
  const displayName = name || (network === 'mainnet' ? 'QKC Mainnet' : 'QKC Testnet')

  const proxy: Record<string, ProxyOptions> = rootRpcUpstream ? {
    '/rpc': {
      target: rootRpcUpstream,
      changeOrigin: true,
      // The upstream node serves JSON-RPC at /.
      rewrite: () => '/',
    },
  } : {}

  for (const { chainId, explorerUrl, rpcUrl } of shards) {
    const prefix = '^/shards/' + chainId
    if (rpcUrl) {
      const target = new URL(rpcUrl)
      proxy[prefix + '/rpc$'] = { target: target.origin, changeOrigin: true, rewrite: () => target.pathname }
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
      __EXPLORER_BUILD__: JSON.stringify(command === 'build'),
      __EXPLORER_CONFIG__: JSON.stringify({ network, name: displayName, shards, publicRootRpcUrl, xShardOutboxAddress }),
    },
    server: {
      proxy,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/config/*-config.json'] },
    },
    preview: { proxy },
  }
})
