import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { effectScope, ref } from 'vue'
import type { Transfer } from '../src/components/TransferHistory.vue'
import { loadVueModule } from './load-vue.ts'
import { RootRpc } from '../src/lib/root-rpc.ts'

const { transferStatus, useTransferHistory, isCanonicalSource, rootProgress, scanShardHistory, shareRootReads } =
  await loadVueModule('/src/components/TransferHistory.vue') as typeof import('../src/components/TransferHistory.vue')

const outbox = '0x000000000000000000000000000000514b430100'
const account = '0x09d005525602d8164c2f6648eadfb2c19a67b541'
const other = '0x' + '11'.repeat(20)
const sourceHash = '0x9208ba8885349cab1779ef73369355a199e8ac99d8cd8cc0479aece7182c6221'
const sourceBlock = '0x12ce4fb69f134f9415a094f71e7d78256d359b829a2bc55dd9c49af7e1b08708'
const depositHash = '0x27c8a77e457d4b9b8b7d0af388452ce72ad53923328d8d173a07442736f3055f'
const previousRoot = '0x' + '21'.repeat(32)
const confirmedRoot = '0x' + '22'.repeat(32)
const blockTime = 1798456897
const sourceHeight = 28148
const transfer: Transfer = {
  source: '110001', destination: '110003', from: account, to: account, hash: sourceHash,
  amount: '700000000000000000', timestamp: blockTime,
}
const hex = (value: number) => '0x' + value.toString(16)
const word = (value: string) => value.padStart(64, '0')
const log = {
  address: outbox,
  blockNumber: hex(sourceHeight), blockHash: sourceBlock, transactionHash: sourceHash, logIndex: '0x0',
  topics: [
    '0x9e4d77797ee1158dd144e07e33c4ea0ca98bff2a80718de89e102e34ffbd682a',
    '0x' + word('1adb3'), '0x' + word(account.slice(2)), '0x' + word(account.slice(2)),
  ],
  data: '0x' + ['9b6e64a8ec60000', 'f4247', '2328', '1', 'a0', '0'].map(word).join(''),
}

function matchesTopics(filter: unknown, topics: string[]) {
  const requested = (filter as { topics: (string | null)[] }).topics
  return requested.every((value, index) => value === null || value === topics[index])
}

function shardHeader(chain: number, height: number) {
  return {
    hash: sourceBlock, number: hex(height), timestamp: hex(blockTime + height - sourceHeight),
    extraData: '0x00000000' + word(chain.toString(16)) + previousRoot.slice(2) + '00'.repeat(80),
  }
}

function rootBlock(number: string, hash: string, parentHash: string, withSource = false) {
  return {
    number, hash, parentHash, timestamp: hex(blockTime), version: '0x0', difficulty: '0x1', totalDifficulty: '0x2',
    miner: '0x' + '00'.repeat(20), coinbaseAmount: '0x0', nonce: '0x0',
    shardHeaderHash: sourceBlock, mixHash: sourceBlock, extraData: '0x', signature: '0x' + '00'.repeat(65),
    trackingData: '0x', size: '0x1', shardBlockHeaders: withSource ? [shardHeader(110001, sourceHeight)] : [],
  }
}

interface RpcCall {
  id: number
  method: string
  params: unknown[]
}

function mockRpc(handler: (path: string, call: RpcCall) => unknown) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const body: RpcCall | RpcCall[] = JSON.parse(String(init?.body))
    const reply = async (call: RpcCall) => ({ jsonrpc: '2.0', id: call.id, result: await handler(String(input), call) })
    return Response.json(Array.isArray(body) ? await Promise.all(body.map(reply)) : await reply(body))
  }
}

test('loads recent source events using both address topics and deduplicates a self-transfer', async t => {
  const filters: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', mockRpc((_path, call) => {
    if (call.method === 'eth_getHeaderByNumber') {
      return shardHeader(110001, call.params[0] === 'latest' ? sourceHeight : Number(call.params[0]))
    }
    assert.equal(call.method, 'eth_getLogs')
    filters.push(call.params[0] as Record<string, unknown>)
    return [log]
  }))
  const signal = new AbortController().signal
  const scan = await scanShardHistory('110001', account, outbox, blockTime, undefined, signal)
  assert.equal(scan.messages.length, 1)
  assert.equal(scan.messages[0].depositHash, depositHash)
  assert.deepEqual(filters.map(filter => filter.topics), [
    [log.topics[0], null, log.topics[2]],
    [log.topics[0], null, null, log.topics[3]],
  ])
  assert.ok(filters.every(filter => filter.fromBlock === log.blockNumber && filter.address === outbox))
  assert.equal((await scanShardHistory('110001', account, outbox, blockTime + 1, scan, signal)).messages.length, 0)
  assert.equal(filters.length, 2, 'the next refresh queries only new block ranges')
})

test('loads a transfer to another recipient for both the sender and receiver', async t => {
  const sentLog = { ...log, topics: [...log.topics.slice(0, 3), '0x' + word(other.slice(2))] }
  t.mock.method(globalThis, 'fetch', mockRpc((_path, call) => {
    if (call.method === 'eth_getHeaderByNumber') return shardHeader(110001, sourceHeight)
    assert.equal(call.method, 'eth_getLogs')
    return matchesTopics(call.params[0], sentLog.topics) ? [sentLog] : []
  }))
  for (const address of [account, other]) {
    const scan = await scanShardHistory('110001', address, outbox, blockTime, undefined, new AbortController().signal)
    assert.equal(scan.messages.length, 1)
    assert.equal(scan.messages[0].from, account)
    assert.equal(scan.messages[0].to, other)
    assert.notEqual(scan.messages[0].depositHash, depositHash)
  }
})

test('estimates the initial window with a sample header and shares root lookups', async t => {
  const calls: RpcCall[] = []
  const before = rootBlock('0x1', previousRoot, sourceBlock)
  const confirmed = rootBlock('0x2', confirmedRoot, previousRoot, true)
  t.mock.method(globalThis, 'fetch', mockRpc((path, call) => {
    calls.push(call)
    const [selector] = call.params
    if (path === '/rpc') return selector === previousRoot ? before : confirmed
    if (call.method === 'eth_getHeaderByNumber') {
      const height = selector === 'latest' ? sourceHeight : Number(selector)
      return { ...shardHeader(110001, height), timestamp: hex(blockTime + (height - sourceHeight) * 10) }
    }
    assert.equal(call.method, 'eth_getLogs')
    return [log]
  }))
  const signal = new AbortController().signal
  const since = blockTime - 3 * 24 * 60 * 60
  const scan = await scanShardHistory('110001', account, outbox, since, undefined, signal)
  const headerCalls = calls.filter(call => call.method === 'eth_getHeaderByNumber')
  assert.deepEqual(headerCalls.map(call => call.params[0]), [
    'latest', hex(sourceHeight - 2048), '0x0', hex(sourceHeight),
  ])
  const pages = calls.filter(call => call.method === 'eth_getLogs').map(call => call.params[0] as { toBlock: string })
  assert.deepEqual(pages.map(page => Number(page.toBlock)), [sourceHeight, sourceHeight, sourceHeight - 16384, sourceHeight - 16384])
  const event = scan.messages[0]
  calls.length = 0
  const sharedRoot = shareRootReads(new RootRpc('/rpc'))
  const proofs = await Promise.all([
    rootProgress(event, undefined, signal, sharedRoot),
    rootProgress(event, undefined, signal, sharedRoot),
  ])
  assert.deepEqual(proofs, Array(2).fill({ block: { height: 2n, hash: confirmedRoot }, included: true }))
  assert.deepEqual(calls.map(call => [call.method, call.params[0]]), [
    ['root_getBlockByHash', previousRoot],
    ['root_getHeaderByNumber', 'latest'],
    ['root_getBlockByNumber', '0x2'],
  ])

  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', mockRpc(() => null))
  await assert.rejects(isCanonicalSource(event, signal), /temporarily unavailable/)
})

function mockStorage(t: TestContext, name: 'localStorage' | 'sessionStorage', data: Record<string, string> = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperties(data, {
    getItem: { value: (key: string) => data[key] ?? null },
    setItem: { value: (key: string, value: string) => { data[key] = value } },
    removeItem: { value: (key: string) => { delete data[key] } },
  })
  Object.defineProperty(globalThis, name, { configurable: true, value: data })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original)
    else Reflect.deleteProperty(globalThis, name)
  })
  return data
}

async function eventually(check: () => void) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try { check(); return } catch (error) {
      if (attempt === 79) throw error
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
}

async function checkTransferTracking(t: TestContext, fixture: { transfer: Transfer; log: typeof log; depositHash: string }) {
  // Each scenario starts with a fresh root RPC cache.
  const { useTransferHistory } = await loadVueModule('/src/components/TransferHistory.vue') as typeof import('../src/components/TransferHistory.vue')
  const { transfer, log, depositHash } = fixture
  const unrelated = '0x' + '33'.repeat(20)
  const before = rootBlock('0x1', previousRoot, sourceBlock)
  const confirmed = rootBlock('0x2', confirmedRoot, previousRoot, true)
  let stage = 0
  let sourceOffline = false
  let holdHead: Promise<void> | undefined
  let checkingHead = false
  let logCalls = 0
  let receiptCalls = 0
  let rootCalls = 0
  let time = blockTime * 1000
  t.mock.method(Date, 'now', () => time)
  const storage = mockStorage(t, 'localStorage', {
    ['qkc-xshard-v1:testnet:' + account + ':' + sourceHash]: JSON.stringify(transfer),
    'explorer-theme': 'dark',
  })
  const session = mockStorage(t, 'sessionStorage')

  t.mock.method(globalThis, 'fetch', mockRpc(async (path, call) => {
    const [param] = call.params
    const destinationBlock = '0x' + (stage === 3 ? 'ab' : stage === 5 ? 'cc' : 'bb').repeat(32)
    if (path === '/rpc') {
      rootCalls++
      if (param === 'latest') return stage >= 2 ? confirmed : before
      if (param === '0x2') return confirmed
      assert.ok(param === previousRoot || param === '0x1')
      return before
    }
    const chain = Number(path.split('/')[2])
    if (call.method === 'eth_getHeaderByNumber') {
      if (chain === 110001 && sourceOffline) throw new Error('Source unavailable')
      if (param === 'latest' && chain === 110003) {
        checkingHead = true
        await holdHead
      }
      const height = chain === 110001 ? sourceHeight - (stage ? 0 : 1) : stage >= 3 ? 28172 : sourceHeight
      const number = param === 'latest' ? height : Number(param)
      const block = shardHeader(chain, number)
      return chain === 110003 && number === 28172 ? { ...block, hash: destinationBlock } : block
    }
    if (call.method === 'eth_getLogs') {
      logCalls++
      return chain === 110001 && stage >= 1 && matchesTopics(param, log.topics) ? [log] : []
    }
    assert.equal(call.method, 'eth_getTransactionReceipt')
    receiptCalls++
    if (chain === 110001) {
      assert.equal(param, sourceHash)
      return stage >= 1 ? { transactionHash: sourceHash, blockHash: sourceBlock, blockNumber: log.blockNumber, status: '0x1', logs: [log] } : null
    }
    assert.equal(param, depositHash)
    if (stage < 3 || stage === 5) return null
    return { transactionHash: depositHash, blockNumber: '0x6e0c', blockHash: destinationBlock,
      status: stage === 3 ? '0x0' : '0x1', logs: [], type: '0x7e' }
  }))
  const connected = ref(account)
  const scope = effectScope()
  t.after(() => scope.stop())
  const history = scope.run(() => useTransferHistory(connected, 'testnet', ['110001', '110003'], outbox))!
  history.remember(transfer)
  const id = history.rows.value[0].id
  assert.equal(transferStatus(history.rows.value[0]), 'Waiting for Source Shard')
  assert.deepEqual(Object.keys(storage), ['explorer-theme'])
  assert.ok(Object.keys(session).some(key => key.endsWith(':row:' + transfer.source + ':' + sourceHash)))
  scope.stop()
  const refreshedScope = effectScope()
  t.after(() => refreshedScope.stop())
  const refreshed = refreshedScope.run(() => useTransferHistory(connected, 'testnet', ['110001', '110003'], outbox))!
  await eventually(() => {
    assert.equal(refreshed.loading.value, false)
    assert.equal(transferStatus(refreshed.rows.value[0]), 'Waiting for Source Shard')
  })

  for (const [next, expected] of [
    [1, 'Waiting for Root Chain'],
    [2, 'Waiting for Destination Shard'],
    [3, 'Destination Transfer Failed'],
    [4, 'Received'],
  ] as const) {
    connected.value = unrelated
    assert.equal(refreshed.rows.value.length, 0)
    stage = next
    time += 11_000
    connected.value = account
    await eventually(() => {
      assert.equal(refreshed.loading.value, false)
      assert.equal(transferStatus(refreshed.rows.value[0]), expected)
      assert.equal(refreshed.rows.value.length, 1)
      assert.equal(refreshed.rows.value[0].id, id)
      assert.equal(refreshed.rows.value[0].transfer.to, transfer.to)
      assert.equal(refreshed.rows.value[0].message?.depositHash, depositHash)
    })
  }

  refreshedScope.stop()
  if (transfer.to !== account) {
    const receiverScope = effectScope()
    t.after(() => receiverScope.stop())
    const received = receiverScope.run(() =>
      useTransferHistory(ref(transfer.to), 'testnet', ['110001', '110003'], outbox))!
    await eventually(() => {
      assert.equal(received.loading.value, false)
      assert.equal(received.rows.value.length, 1)
      assert.equal(transferStatus(received.rows.value[0]), 'Received')
      assert.equal(received.rows.value[0].transfer.from, account)
      assert.equal(received.rows.value[0].transfer.to, transfer.to)
      assert.equal(received.rows.value[0].message?.depositHash, depositHash)
    })
    receiverScope.stop()
  }
  const reopened = effectScope()
  t.after(() => reopened.stop())
  const beforeReload = { logCalls, receiptCalls, rootCalls }
  checkingHead = false
  let releaseHead = () => {}
  holdHead = new Promise<void>(resolve => { releaseHead = resolve })
  const restored = reopened.run(() => useTransferHistory(connected, 'testnet', ['110001', '110003'], outbox))!
  await eventually(() => assert.equal(checkingHead, true))
  assert.equal(restored.loading.value, true)
  assert.equal(restored.rows.value.length, 1, 'cached history is visible before RPC requests finish')
  assert.equal(transferStatus(restored.rows.value[0]), 'Received')
  assert.equal(restored.rows.value[0].root?.height, 2n)
  assert.equal(restored.rows.value[0].destination?.block.height, 28172n)
  releaseHead()
  await eventually(() => {
    assert.equal(restored.loading.value, false)
    assert.equal(restored.rows.value.length, 1)
    assert.equal(restored.rows.value[0].transfer.hash, sourceHash)
    assert.equal(transferStatus(restored.rows.value[0]), 'Received')
  })
  assert.deepEqual({ logCalls, receiptCalls, rootCalls }, beforeReload,
    'the validated warm checkpoints avoid querying logs and roots or receipts for settled transfers')

  // The destination block containing the successful receipt was replaced.
  connected.value = unrelated
  const checkpointKey = Object.keys(session).find(key => key.includes(account) && key.endsWith(':checkpoint:110001'))!
  const previousScan = JSON.parse(session[checkpointKey])
  previousScan.tip.height = String(sourceHeight - 1)
  previousScan.messages = []
  session[checkpointKey] = JSON.stringify(previousScan)
  if (transfer.to !== account) {
    // The faster status poll observed a receipt above the most recent history checkpoint.
    const key = Object.keys(session).find(key => key.includes(account) && key.endsWith(':checkpoint:110003'))!
    const scan = JSON.parse(session[key])
    scan.tip = { height: '28171', hash: sourceBlock }
    session[key] = JSON.stringify(scan)
  }
  sourceOffline = true
  stage = 5
  time += 70_000
  connected.value = account
  await eventually(() => assert.equal(restored.loading.value, false))
  assert.equal(restored.historyError.value, true)
  assert.deepEqual(restored.rows.value.map(transferStatus), ['Waiting for Destination Shard'])
  assert.equal(restored.rows.value[0].id, id)
  assert.equal(receiptCalls, beforeReload.receiptCalls + 1)
  sourceOffline = false
  connected.value = unrelated
  stage = 6
  time += 70_000
  connected.value = account
  await eventually(() => {
    assert.equal(restored.loading.value, false)
    assert.deepEqual(restored.rows.value.map(transferStatus), ['Received'])
    assert.equal(restored.rows.value[0].destination?.block.hash, '0x' + 'bb'.repeat(32))
  })

  reopened.stop()
  for (const key of Object.keys(session)) delete session[key]
  stage = 0
  const freshScope = effectScope()
  t.after(() => freshScope.stop())
  const fresh = freshScope.run(() => useTransferHistory(connected, 'testnet', ['110001', '110003'], outbox))!
  const beforeFresh = receiptCalls
  await eventually(() => assert.equal(fresh.loading.value, false))
  assert.deepEqual(fresh.rows.value, [], 'a fresh session cannot restore a submission absent from the chain')
  assert.equal(receiptCalls, beforeFresh)
  fresh.remember({ ...transfer, timestamp: blockTime - 3 * 86400 - 1 })
  await eventually(() => assert.ok(!Object.keys(session).some(key => key.includes(':row:'))))
  assert.deepEqual(fresh.rows.value, [])
  assert.equal(receiptCalls, beforeFresh, 'expired local hashes are not polled')
}

for (const fixture of [
  { transfer, log, depositHash },
  {
    transfer: { ...transfer, to: other },
    log: { ...log, topics: [...log.topics.slice(0, 3), '0x' + word(other.slice(2))] },
    depositHash: '0xba01de5f774f837d4b9233b1cdf76d302fe04de44893aae9c2fdfdc50cafaf80',
  },
]) {
  test(`tracks a submitted transfer to ${fixture.transfer.to === account ? 'self' : 'another recipient'} through source, root and destination after changing accounts`,
    t => checkTransferTracking(t, fixture))
}

test('rechecks a cached root even while the destination receipt is missing', async t => {
  const { useTransferHistory } = await loadVueModule('/src/components/TransferHistory.vue') as typeof import('../src/components/TransferHistory.vue')
  t.mock.method(Date, 'now', () => blockTime * 1000)
  const id = transfer.source + ':' + sourceHash
  const message = { ...transfer, depositHash, logIndex: '0',
    origin: { height: String(sourceHeight), hash: sourceBlock, previousRoot, timestamp: blockTime } }
  mockStorage(t, 'sessionStorage', {
    ['qkc-xshard-history-v1:testnet:' + outbox + ':' + account + ':row:' + id]: JSON.stringify({
      id, transfer, message, root: { height: '2', hash: confirmedRoot },
    }),
  })
  t.mock.method(globalThis, 'fetch', mockRpc((path, call) => {
    if (path === '/rpc') return rootBlock('0x2', '0x' + '44'.repeat(32), previousRoot)
    if (call.method === 'eth_getHeaderByNumber') return shardHeader(Number(path.split('/')[2]), sourceHeight)
    if (call.method === 'eth_getLogs') return path.includes(transfer.source) && matchesTopics(call.params[0], log.topics) ? [log] : []
    return null
  }))
  const scope = effectScope()
  t.after(() => scope.stop())
  const history = scope.run(() => useTransferHistory(ref(account), 'testnet', [transfer.source, transfer.destination], outbox))!
  await eventually(() => {
    assert.equal(history.loading.value, false)
    assert.equal(history.rows.value[0].root, undefined)
    assert.equal(transferStatus(history.rows.value[0]), 'Checking Confirmations')
  })
})

test('a missing historical deposit header does not hide new outgoing transfers on the same shard', async t => {
  const { useTransferHistory } = await loadVueModule('/src/components/TransferHistory.vue') as typeof import('../src/components/TransferHistory.vue')
  t.mock.method(Date, 'now', () => blockTime * 1000)
  const key = 'qkc-xshard-history-v1:testnet:' + outbox + ':' + account
  const incoming = { ...transfer, source: transfer.destination, destination: transfer.source, from: other,
    hash: '0x' + '55'.repeat(32), timestamp: blockTime - 10 }
  const id = incoming.source + ':' + sourceBlock + ':0'
  const message = { ...incoming, depositHash, logIndex: '0',
    origin: { height: '1', hash: sourceBlock, previousRoot, timestamp: incoming.timestamp } }
  mockStorage(t, 'sessionStorage', {
    [key + ':row:' + id]: JSON.stringify({
      id, transfer: incoming, message, root: { height: '2', hash: confirmedRoot },
      destination: { block: { height: String(sourceHeight - 1), hash: sourceBlock }, successful: true },
    }),
  })
  let unavailable = true
  const sent = { ...log, topics: [...log.topics.slice(0, 3), '0x' + word(other.slice(2))] }
  t.mock.method(globalThis, 'fetch', mockRpc((path, call) => {
    const [selector] = call.params
    if (path === '/rpc') return selector === previousRoot ? rootBlock('0x1', previousRoot, sourceBlock)
      : rootBlock('0x2', confirmedRoot, previousRoot, true)
    if (call.method === 'eth_getHeaderByNumber') {
      if (path.includes(incoming.source)) throw new Error('Remote shard offline')
      if (unavailable && selector === hex(sourceHeight - 1)) return null
      return shardHeader(110001, selector === 'latest' ? sourceHeight : Number(selector))
    }
    if (call.method === 'eth_getLogs') return matchesTopics(selector, sent.topics) ? [sent] : []
    return null
  }))
  const scope = effectScope()
  t.after(() => scope.stop())
  const connected = ref(account)
  const history = scope.run(() => useTransferHistory(connected, 'testnet', [transfer.source, transfer.destination], outbox))!
  await eventually(() => assert.equal(history.loading.value, false))
  assert.deepEqual(history.rows.value.map(row => row.transfer.to), [other, account])
  assert.equal(history.rows.value[1].updateError, true)
  assert.equal(transferStatus(history.rows.value[1]), 'Status Unavailable')
  unavailable = false
  connected.value = ''
  connected.value = account
  await eventually(() => assert.equal(history.loading.value, false))
  assert.equal(history.rows.value[1].updateError, false)
  assert.equal(transferStatus(history.rows.value[1]), 'Received')
})

test('expired checkpoint events trigger no status RPC when the shard scan fails', async t => {
  t.mock.method(Date, 'now', () => (blockTime + 3 * 86400 + 1) * 1000)
  const checkpoint = JSON.stringify({
    since: blockTime - 60,
    tip: { height: String(sourceHeight), hash: sourceBlock },
    messages: [{
      ...transfer, origin: { height: String(sourceHeight), hash: sourceBlock, previousRoot, timestamp: blockTime },
      logIndex: '0', depositHash,
    }],
  })
  mockStorage(t, 'sessionStorage', {
    ['qkc-xshard-history-v1:testnet:' + outbox + ':' + account + ':checkpoint:' + transfer.source]: checkpoint,
  })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', mockRpc((path, call) => {
    calls.push([path, call.method, ...call.params].join(' '))
    throw new Error('Shard unavailable')
  }))
  const scope = effectScope()
  t.after(() => scope.stop())
  const history = scope.run(() => useTransferHistory(ref(account), 'testnet', [transfer.source, transfer.destination], outbox))!
  await eventually(() => assert.equal(history.loading.value, false))
  assert.equal(history.historyError.value, true)
  assert.deepEqual(history.rows.value, [])
  assert.deepEqual(calls.sort(), [transfer.source, transfer.destination].map(chain =>
    '/shards/' + chain + '/rpc eth_getHeaderByNumber latest'))
})

test('each transfer saves its confirmed steps before other receipts finish and resumes after a timeout', async t => {
  t.mock.method(Date, 'now', () => blockTime * 1000)
  const key = 'qkc-xshard-history-v1:testnet:' + outbox + ':' + account
  const secondHash = '0x' + '92'.repeat(32)
  const secondDeposit = '0x' + '41'.repeat(32)
  const origin = { height: String(sourceHeight), hash: sourceBlock, timestamp: blockTime, previousRoot }
  const events = [sourceHash, secondHash].map((hash, i) => ({
    ...transfer, hash, origin, logIndex: String(i), depositHash: i ? secondDeposit : depositHash,
  }))
  const ids = events.map(event => event.source + ':' + event.hash)
  const session = mockStorage(t, 'sessionStorage', {
    [key]: JSON.stringify(events.map((event, i) => ({ id: ids[i], transfer: event, message: event }))),
  })
  const gates = events.map(() => {
    let release = () => {}
    const wait = new Promise<void>(resolve => { release = resolve })
    return { wait, release }
  })
  let offline = false
  const receiptCalls: unknown[] = []
  t.mock.method(globalThis, 'fetch', mockRpc(async (path, call) => {
    const [selector] = call.params
    if (path === '/rpc') {
      return selector === previousRoot ? rootBlock('0x1', previousRoot, sourceBlock)
        : rootBlock('0x2', confirmedRoot, previousRoot, true)
    }
    if (call.method === 'eth_getHeaderByNumber') {
      if (selector === 'latest' || offline) throw new Error('Shard unavailable')
      return shardHeader(110001, Number(selector))
    }
    assert.equal(call.method, 'eth_getTransactionReceipt')
    receiptCalls.push(selector)
    if (offline) throw new Error('Receipt unavailable')
    await gates[selector === depositHash ? 0 : 1].wait
    return { transactionHash: selector, status: '0x1', type: '0x7e', blockHash: sourceBlock, blockNumber: '0x1', logs: [] }
  }))
  const restore = () => useTransferHistory(ref(account), 'testnet', [transfer.source, transfer.destination], outbox)
  const first = effectScope()
  t.after(() => first.stop())
  first.run(restore)
  const saved = (id: string) => JSON.parse(session[key + ':row:' + id])
  await eventually(() => {
    assert.equal(receiptCalls.length, 2)
    assert.ok(ids.every(id => saved(id).root.hash === confirmedRoot))
  })
  const pendingBytes = session[key + ':row:' + ids[1]]
  gates[0].release()
  await eventually(() => assert.equal(saved(ids[0]).destination.successful, true))
  assert.equal(session[key + ':row:' + ids[1]], pendingBytes)
  first.stop()
  offline = true
  gates[1].release()
  receiptCalls.length = 0
  const second = effectScope()
  t.after(() => second.stop())
  const restored = second.run(restore)!
  await eventually(() => assert.equal(restored.loading.value, false))
  assert.deepEqual(receiptCalls, [secondDeposit])
  assert.deepEqual(restored.rows.value.map(transferStatus), ['Received', 'Waiting for Destination Shard'])
  assert.equal(saved(ids[1]).root.hash, confirmedRoot)
  assert.equal(saved(ids[1]).updateError, true)
})

test('a late wallet hash adopts the indexed transfer and a damaged legacy list does not hide other submissions', async t => {
  t.mock.method(Date, 'now', () => blockTime * 1000)
  const prefix = 'qkc-xshard-history-v1:testnet:' + outbox + ':' + account
  const eventId = transfer.source + ':' + sourceBlock + ':0'
  const message = { ...transfer, depositHash, logIndex: '0',
    origin: { height: String(sourceHeight), hash: sourceBlock, previousRoot, timestamp: blockTime } }
  const later = { ...transfer, hash: '0x' + '88'.repeat(32) }
  const session = mockStorage(t, 'sessionStorage', {
    [prefix]: '{',
    [prefix + ':submission:' + later.source + ':' + later.hash]: JSON.stringify(later),
    [prefix + ':row:' + eventId]: JSON.stringify({
      id: eventId, transfer, message, root: { height: '2', hash: confirmedRoot },
      destination: { block: { height: '16', hash: sourceBlock }, successful: true },
    }),
  })
  t.mock.method(globalThis, 'fetch', mockRpc(() => null))
  const scope = effectScope()
  t.after(() => scope.stop())
  const history = scope.run(() => useTransferHistory(ref(account), 'testnet', [transfer.source, transfer.destination], outbox))!
  await eventually(() => assert.equal(history.loading.value, false))
  history.remember(transfer)
  const matching = history.rows.value.filter(row => row.transfer.hash === sourceHash)
  assert.deepEqual(matching.map(transferStatus), ['Received'])
  assert.equal(matching[0].id, transfer.source + ':' + sourceHash)
  assert.ok(!session[prefix + ':row:' + eventId])
  assert.ok(history.rows.value.some(row => row.transfer.hash === later.hash))
})
