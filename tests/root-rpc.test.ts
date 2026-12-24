import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RootRpc, type RootBlock } from '../src/lib/root-rpc.ts'

interface BlockRequest {
  id: number
  jsonrpc: string
  method: string
  params: [string]
}

function blockAt(height: number): RootBlock {
  const hash = (number: number) => `0x${number.toString(16).padStart(64, '0')}`
  return {
    version: '0x1',
    number: `0x${height.toString(16)}`,
    hash: hash(height),
    parentHash: hash(Math.max(0, height - 1)),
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
