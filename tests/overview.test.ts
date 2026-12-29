import assert from 'node:assert/strict'
import test from 'node:test'
import { difficulty, discountedDifficulty, interval, localTime, shardBalance, shardGasPrice } from '../src/lib/overview.ts'

test('QKC difficulty and block intervals preserve integer precision', () => {
  assert.equal(difficulty('0x4610'), '17.936 k')
  assert.equal(difficulty('129215000000'), '129.215 G')
  assert.equal(difficulty('2345678'), '2.346 M')
  assert.equal(discountedDifficulty(17936n, 20), 896n)
  assert.equal(discountedDifficulty(7n, 20), 1n)
  assert.equal(interval('0x20', '0x1a'), '6 sec')
  assert.equal(interval('0x20'), '—')
})

test('Pacific timestamps follow daylight saving time', () => {
  assert.equal(localTime('0'), '1969-12-31 16:00:00 PST')
  assert.equal(localTime(String(Date.UTC(2026, 6, 1) / 1000)), '2026-06-30 17:00:00 PDT')
})

test('reads the selected shard balance from the latest block', async t => {
  const address = '0x' + '11'.repeat(20)
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/shards/110002/rpc')
    assert.deepEqual(JSON.parse(String(init.body)), {
      jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'],
    })
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' })
  })
  assert.equal(await shardBalance('110002', address, new AbortController().signal), 10n ** 18n)
})

test('reads gas price from the selected source shard and surfaces a missing quote', async t => {
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    requests.push(path)
    assert.deepEqual(JSON.parse(String(init.body)), {
      jsonrpc: '2.0', id: 1, method: 'eth_gasPrice', params: [],
    })
    return Response.json(path === '/shards/110001/rpc'
      ? { jsonrpc: '2.0', id: 1, result: '0x77359400' }
      : { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'gas price unavailable' } })
  })
  const { signal } = new AbortController()
  assert.equal(await shardGasPrice('110001', signal), 2_000_000_000n)
  await assert.rejects(shardGasPrice('110002', signal), /Invalid shard RPC response/)
  assert.deepEqual(requests, ['/shards/110001/rpc', '/shards/110002/rpc'])
})
