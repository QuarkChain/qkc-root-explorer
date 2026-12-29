import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { setup } from '@css-render/vue3-ssr'
import { NConfigProvider, NSelect } from 'naive-ui'
import { explorerTheme } from '../src/theme.ts'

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
