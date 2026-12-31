import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { setup } from '@css-render/vue3-ssr'
import { NConfigProvider, NSelect } from 'naive-ui'
import { explorerTheme } from '../src/theme.ts'
import { loadVueModule } from './load-vue.ts'

test('the app shell still renders when local storage is blocked', async t => {
  const { default: App } = await loadVueModule('/src/App.vue') as typeof import('../src/App.vue')
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('Storage blocked', 'SecurityError') },
  })
  const app = createSSRApp(App)
  app.config.globalProperties.$route = { path: '/' } as typeof app.config.globalProperties.$route
  app.component('RouterLink', () => h('a'))
  app.component('RouterView', () => h('div', 'page content'))
  setup(app)
  assert.match(await renderToString(app), /page content/)
})

test('the transfer shard selector renders with the explorer theme', async () => {
  const app = createSSRApp(() => h(NConfigProvider, { themeOverrides: explorerTheme }, {
    default: () => h(NSelect, {
      value: '110001',
      options: [{ label: 'Shard 110001', value: '110001' }],
    }),
  }))
  setup(app)
  assert.match(await renderToString(app), /Shard 110001/)
})
