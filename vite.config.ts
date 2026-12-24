import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const proxy = {
    '/rpc': {
      target: env.ROOT_RPC_UPSTREAM || 'http://65.108.230.142:18391',
      changeOrigin: true,
      rewrite: () => '/',
    },
  }
  return {
    plugins: [vue()],
    server: { proxy },
    preview: { proxy },
  }
})
