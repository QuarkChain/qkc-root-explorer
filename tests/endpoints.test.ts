import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'vite'
import { parseConfig } from '../src/config.ts'
import { createEndpoints } from '../src/lib/endpoints.ts'
import testnet from '../config/testnet-config.json' with { type: 'json' }

test('Vite produces direct testnet endpoints even under a development NODE_ENV', async t => {
  const { NODE_ENV, EXPLORER_NETWORK } = process.env
  t.after(() => {
    if (NODE_ENV === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = NODE_ENV
    if (EXPLORER_NETWORK === undefined) delete process.env.EXPLORER_NETWORK
    else process.env.EXPLORER_NETWORK = EXPLORER_NETWORK
  })
  process.env.NODE_ENV = 'development'
  process.env.EXPLORER_NETWORK = 'testnet'
  const result = await build({
    logLevel: 'error',
    build: { lib: { entry: 'src/lib/endpoints.ts', formats: ['es'] }, write: false },
  })
  const [bundle] = Array.isArray(result) ? result : [result]
  assert.ok('output' in bundle)
  const entry = bundle.output.find(file => file.type === 'chunk' && file.isEntry)
  assert.ok(entry?.type === 'chunk')
  const { endpoints } = await import('data:text/javascript;base64,' + Buffer.from(entry.code).toString('base64'))
  assert.equal(endpoints.root, testnet.publicRootRpcUrl)
  assert.equal(endpoints.shard('110008'), testnet.shardRpcUpstreams['110008'])
  assert.equal(endpoints.pending('110008'), testnet.shards[7].explorerUrl + '/api/v2/transactions?filter=pending')
})

test('static testnet builds can read root, shard and pending data without a proxy', () => {
  const api = createEndpoints(parseConfig(testnet))
  assert.equal(api.root, 'https://rpc.testnet.quarkchain.io/')
  for (let i = 0; i < 8; i++) {
    const chain = String(110001 + i)
    assert.equal(api.shard(chain), 'https://rpc.testnet.quarkchain.io/shard/' + i)
    assert.equal(api.pending(chain), 'https://shards.explorer.testnet.quarkchain.io:' + (8101 + i) + '/api/v2/transactions?filter=pending')
  }
  assert.throws(() => api.shard('110009'), /Missing public RPC/)
  assert.throws(() => parseConfig({ ...testnet, shardRpcUpstreams: {} }), /every enabled shard/)
  assert.throws(() => parseConfig({ ...testnet, publicRootRpcUrl: 'https://user:pass@example.com/' }), /Root RPC URL/)
})

test('development and private upstreams keep the same-origin proxy routes', () => {
  const privateConfig = parseConfig({ ...testnet, publicRootRpcUrl: undefined, rootRpcUpstream: 'https://internal.example/' })
  for (const api of [createEndpoints(), createEndpoints(privateConfig)]) {
    assert.equal(api.root, '/rpc')
    assert.equal(api.shard('110008'), '/shards/110008/rpc')
    assert.equal(api.pending('110008'), '/shards/110008/pending')
  }
})
