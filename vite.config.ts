import { defineConfig, loadEnv } from 'vite'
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

  const { name, shards, rootRpcUpstream } = parseConfig(network === 'mainnet' ? mainnetConfig : testnetConfig)
  const displayName = name || (network === 'mainnet' ? 'QKC Mainnet' : 'QKC Testnet')

  const proxy = rootRpcUpstream ? {
    '/rpc': {
      target: rootRpcUpstream,
      changeOrigin: true,
      // The upstream node serves JSON-RPC at /.
      rewrite: () => '/',
    },
  } : undefined

  return {
    plugins: [vue()],
    define: {
      __EXPLORER_CONFIG__: JSON.stringify({ network, name: displayName, shards }),
    },
    server: {
      proxy,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/config/*-config.json'] },
    },
    preview: { proxy },
  }
})
