import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RootRpc, type RootBlock } from '../src/lib/root-rpc.ts'

interface BlockRequest {
  id: number
  jsonrpc: string
  method: string
  params: [string]
}

function blockAt(height: number, branch = 0): RootBlock {
  const hash = (number: number) => `0x${number.toString(16).padStart(64, '0')}`
  return {
    version: '0x1',
    number: `0x${height.toString(16)}`,
    hash: hash(height + branch),
    parentHash: hash(Math.max(0, height - 1) + branch),
    shardHeaderHash: hash(0),
    miner: `0x${'0'.repeat(40)}`,
    coinbaseAmount: '0x0',
    timestamp: '0x1',
    difficulty: '0x1',
    totalDifficulty: '0x1',
    extraData: '0x',
    nonce: '0x0',
    mixHash: hash(0),
    signature: `0x${'0'.repeat(130)}`,
    shardBlockHeaders: [],
    trackingData: '0x',
    size: '0x1',
  }
}

function batchReplies(requests: BlockRequest[]) {
  return requests.map(({ id, params }) => ({ jsonrpc: '2.0', id, result: blockAt(Number(params[0])) }))
}

test('a ten-block page uses one POST and orders replies by request ID', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/rpc')
    assert.equal(init.method, 'POST')
    const requests = JSON.parse(String(init.body)) as BlockRequest[]
    assert.equal(requests.length, 10)
    assert.ok(requests.every(({ jsonrpc, method }) => jsonrpc === '2.0' && method === 'root_getBlockByNumber'))
    return Response.json(batchReplies(requests).reverse())
  })

  const blocks = await new RootRpc('/rpc').page(19n, 10)

  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(blocks.map(({ number }) => Number(number)), [19, 18, 17, 16, 15, 14, 13, 12, 11, 10])
})

test('a batch with duplicate reply IDs is rejected', async (context) => {
  context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const [reply] = batchReplies(JSON.parse(String(init.body)) as BlockRequest[])
    return Response.json([reply, reply])
  })

  await assert.rejects(new RootRpc('/rpc').page(2n, 2), /Missing Root RPC batch response ID/)
})

test('a page near genesis requests only heights that exist', async (context) => {
  context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const requests = JSON.parse(String(init.body)) as BlockRequest[]
    assert.deepEqual(requests.map(({ params }) => params[0]), ['0x2', '0x1', '0x0'])
    return Response.json(batchReplies(requests))
  })

  const blocks = await new RootRpc('/rpc').page(2n, 10)
  assert.deepEqual(blocks.map(({ number }) => Number(number)), [2, 1, 0])
})

test('list blocks are reused by height and hash and overlapping pages fetch only missing blocks', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const requests = JSON.parse(String(init.body)) as BlockRequest[]
    return Response.json(batchReplies(requests))
  })
  const rpc = new RootRpc('/rpc')
  const blocks = await rpc.page(19n, 6)
  assert.deepEqual(await rpc.block('19'), blocks[0])
  assert.deepEqual(await rpc.block(blocks[0]!.hash), blocks[0])
  await rpc.page(19n, 10)
  assert.equal(fetch.mock.callCount(), 2)
  const requests = JSON.parse(String(fetch.mock.calls[1]!.arguments[1]!.body)) as BlockRequest[]
  assert.deepEqual(requests.map(({ params }) => Number(params[0])), [13, 12, 11, 10])
})

test('height cache expires so a changed canonical block is fetched again', async (context) => {
  let now = 1_000
  context.mock.method(Date, 'now', () => now)
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as BlockRequest
    return Response.json({ jsonrpc: '2.0', id: request.id, result: blockAt(19) })
  })
  const rpc = new RootRpc('/rpc')
  await rpc.block('19')
  now += 10_001
  await rpc.block('19')
  assert.equal(fetch.mock.callCount(), 2)
})

test('temporary HTTP failures are retried automatically', async (context) => {
  const timeout = context.mock.method(AbortSignal, 'timeout')
  let attempts = 0
  context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (++attempts === 1) return new Response('', { status: 503 })
    const request = JSON.parse(String(init.body)) as BlockRequest
    return Response.json({ jsonrpc: '2.0', id: request.id, result: blockAt(19) })
  })
  assert.equal((await new RootRpc('/rpc').block('19'))?.number, '0x13')
  assert.equal(attempts, 2)
  assert.equal(timeout.mock.callCount(), 1)
})

test('cancellation during backoff stops retries', async (context) => {
  const controller = new AbortController()
  const fetch = context.mock.method(globalThis, 'fetch', async () => {
    setTimeout(() => controller.abort(), 10)
    return new Response('', { status: 503 })
  })
  await assert.rejects(new RootRpc('/rpc').block('19', controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('permanent HTTP failures are not retried', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }))
  await assert.rejects(new RootRpc('/rpc').block('19'), /HTTP 403/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('hash lookups cannot overwrite the canonical height cache', async (context) => {
  const canonical = blockAt(19)
  const orphan = blockAt(19, 100)
  const otherOrphan = blockAt(19, 200)
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as BlockRequest
    const result = request.method === 'root_getBlockByHash'
      ? request.params[0] === orphan.hash ? orphan : otherOrphan
      : canonical
    return Response.json({ jsonrpc: '2.0', id: request.id, result })
  })
  const rpc = new RootRpc('/rpc')
  assert.deepEqual(await rpc.block(orphan.hash), orphan)
  assert.deepEqual(await rpc.block('19'), canonical)
  assert.equal(fetch.mock.callCount(), 2)
  assert.deepEqual(await rpc.block(otherOrphan.hash), otherOrphan)
  assert.deepEqual(await rpc.block('19'), canonical)
  assert.deepEqual(await rpc.block(orphan.hash), orphan)
  assert.equal(fetch.mock.callCount(), 3)
})

test('a reorg with mixed cached and new blocks reloads the complete page once', async (context) => {
  let branch = 0
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as BlockRequest | BlockRequest[]
    const reply = ({ id, params }: BlockRequest) => ({
      jsonrpc: '2.0', id, result: blockAt(Number(params[0]), branch),
    })
    return Response.json(Array.isArray(request) ? request.map(reply) : reply(request))
  })
  const rpc = new RootRpc('/rpc')
  await rpc.block('19')
  branch = 100
  const blocks = await rpc.page(19n, 2)
  assert.deepEqual(blocks, [blockAt(19, branch), blockAt(18, branch)])
  assert.equal(fetch.mock.callCount(), 3)
  const refreshed = JSON.parse(String(fetch.mock.calls[2]!.arguments[1]!.body)) as BlockRequest[]
  assert.deepEqual(refreshed.map(({ params }) => Number(params[0])), [19, 18])
  assert.deepEqual(await rpc.block('19'), blocks[0])
  assert.equal(fetch.mock.callCount(), 3)
})

test('a persistently inconsistent page fails after one complete reload', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const requests = JSON.parse(String(init.body)) as BlockRequest[]
    return Response.json(requests.map(({ id, params }, index) => ({
      jsonrpc: '2.0', id, result: blockAt(Number(params[0]), index * 100),
    })))
  })
  await assert.rejects(new RootRpc('/rpc').page(19n, 2), /chain changed/)
  assert.equal(fetch.mock.callCount(), 2)
})

test('the total timeout also stops retry backoff', async (context) => {
  const controller = new AbortController()
  context.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    assert.equal(milliseconds, 12_000)
    setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), 10)
    return controller.signal
  })
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }))
  await assert.rejects(new RootRpc('/rpc').block('19'), /response timed out/)
  assert.equal(fetch.mock.callCount(), 1)
})
