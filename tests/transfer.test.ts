import assert from 'node:assert/strict'
import test from 'node:test'
import { Interface } from 'ethers'
import type { WalletProvider } from '../src/composables/transfer-wallet.ts'
import { loadVueModule } from './load-vue.ts'
import { parseConfig } from '../src/config.ts'
import testnetConfig from '../config/testnet-config.json' with { type: 'json' }

const { estimateDestinationFee, qkcUnits, sendTransfer, shardBalance, shardGasPrice, transferRecipient } =
  await loadVueModule('/src/views/TransferView.vue') as typeof import('../src/views/TransferView.vue')

const sender = '0x' + '11'.repeat(20)
const outbox = '0x000000000000000000000000000000514b430100'
const hash = '0x' + 'ab'.repeat(32)
const source = '110001'
const destination = '110002'

function mockWallet(request: WalletProvider['request']): WalletProvider {
  return { request }
}

test('parses native QKC amounts down to one base unit', () => {
  assert.equal(qkcUnits('0.000000000000000001'), 1n)
  assert.equal(qkcUnits('1.123456789123456789'), 1123456789123456789n)
  for (const value of ['0', '-1', '1e2', '0.0000000000000000001', '9'.repeat(80)]) {
    assert.equal(qkcUnits(value), null)
  }
})

test('resolves an empty recipient to the current wallet and validates explicit addresses', () => {
  const recipient = '0x' + '22'.repeat(20)
  assert.equal(transferRecipient('', sender), sender)
  assert.equal(transferRecipient('   ', recipient), recipient)
  assert.equal(transferRecipient(' ' + recipient + ' ', sender), recipient)
  assert.equal(transferRecipient(recipient.slice(2), sender), recipient)
  assert.equal(transferRecipient('XE65GB6LDNXYOFTX0NSV3FUWKOWIXAMJK36', sender), '0x8ba1f109551bD432803012645Ac136ddd64DBA72')
  assert.equal(transferRecipient('', ''), null)
  for (const address of ['0x1234', 'alice.eth', '0x' + '00'.repeat(20), '00'.repeat(20),
    'XE54' + 'Z'.repeat(31), // A valid ICAP checksum can still encode more than 20 bytes.
    '0x52908400098527886E0F7030069857D2E4169Ee7']) {
    assert.equal(transferRecipient(address, sender), null)
  }
})

test('uses the resolved recipient in gas estimation and sending while keeping the sender and outbox', async () => {
  const abi = new Interface(['function send(uint256 dstShard,address to,uint256 value,uint64 gasLimit,bool isMove,bytes data) payable'])
  const recipient = '0x' + '22'.repeat(20)
  for (const [input, expectedRecipient] of [
    ['', sender], ['   ', sender], [' ' + recipient + ' ', recipient],
    [recipient.slice(2), recipient],
    ['XE65GB6LDNXYOFTX0NSV3FUWKOWIXAMJK36', '0x8ba1f109551bD432803012645Ac136ddd64DBA72'],
  ]) {
    let estimated: unknown
    let sent = false
    const wallet = mockWallet(async ({ method, params }) => {
      switch (method) {
        case 'eth_accounts': return [sender]
        case 'eth_chainId': return '0x1adb1'
        case 'eth_gasPrice': return '0x1'
        case 'eth_getBalance': return '0x100000'
        case 'eth_estimateGas': {
          const tx = params?.[0] as { from: string; to: string; data: string }
          assert.equal(tx.from, sender)
          assert.equal(tx.to, outbox)
          const args = abi.decodeFunctionData('send', tx.data)
          assert.equal(args.to, expectedRecipient)
          assert.equal(args.dstShard, BigInt(destination))
          assert.equal(args.value, 1000n)
          estimated = tx
          return '0xfde8'
        }
        case 'eth_sendTransaction':
          assert.deepEqual(params, [estimated])
          sent = true
          return hash
        default: throw new Error(method)
      }
    })
    assert.equal(await sendTransfer(wallet, source, destination, sender, 1000n, outbox, input), hash)
    assert.equal(sent, true)
  }
})

test('rejects an invalid explicit recipient before making any wallet requests', async () => {
  const wallet = mockWallet(async ({ method }) => { throw new Error('Unexpected method ' + method) })
  for (const recipient of ['invalid', '0x1234', '0x' + '00'.repeat(20), 'XE54' + 'Z'.repeat(31)]) {
    await assert.rejects(sendTransfer(wallet, source, destination, sender, 1n, outbox, recipient), /recipient address/)
  }
})

test('encodes the outbox move and prepays exactly 9000 destination gas at the transaction price', async () => {
  // ABI reference from cast calldata for 1 QKC to sender on chain 110002.
  const data = '0xf7f7c1c9' + [
    '000000000000000000000000000000000000000000000000000000000001adb2',
    '0000000000000000000000001111111111111111111111111111111111111111',
    '0000000000000000000000000000000000000000000000000de0b6b3a7640000',
    '0000000000000000000000000000000000000000000000000000000000002328',
    '0000000000000000000000000000000000000000000000000000000000000001',
    '00000000000000000000000000000000000000000000000000000000000000c0',
    '0000000000000000000000000000000000000000000000000000000000000000',
  ].join('')
  const tx = { from: sender, to: outbox, data, gasPrice: '0x77359400',
    value: '0x' + (1000018000000000000n).toString(16) }
  const wallet = mockWallet(async ({ method, params }) => {
    switch (method) {
      case 'eth_accounts': return [sender]
      case 'eth_chainId': return '0x1adb1'
      case 'eth_gasPrice': return tx.gasPrice
      case 'eth_getBalance':
        assert.deepEqual(params, [sender, 'latest'])
        return '0x' + (BigInt(tx.value) + 65_000n * BigInt(tx.gasPrice)).toString(16)
      case 'eth_estimateGas':
        assert.deepEqual(params, [{ ...tx, chainId: '0x1adb1' }])
        return '0xfde8'
      case 'eth_sendTransaction':
        assert.deepEqual(params, [{ ...tx, chainId: '0x1adb1' }])
        return hash
      default: throw new Error(method)
    }
  })
  assert.deepEqual(await estimateDestinationFee(wallet), {
    gas: 9000n, gasPrice: 2000000000n, fee: 18000000000000n,
  })
  assert.equal(await sendTransfer(wallet, source, destination, sender, 10n ** 18n, outbox), hash)
})

test('stops before signing when the amount plus the wallet-quoted destination fee exceeds the balance by one wei', async () => {
  const wallet = mockWallet(async ({ method }) => {
    switch (method) {
      case 'eth_accounts': return [sender]
      case 'eth_chainId': return '0x1adb1'
      case 'eth_gasPrice': return '0x2'
      case 'eth_getBalance': return '0x' + (10n ** 18n + 17_999n).toString(16)
      default: throw new Error('Unexpected method ' + method)
    }
  })
  await assert.rejects(sendTransfer(wallet, source, destination, sender, 10n ** 18n, outbox), /balance must cover.*destination fee/)
})

test('stops before signing when the balance is one wei short of covering both fees', async () => {
  const wallet = mockWallet(async ({ method }) => {
    switch (method) {
      case 'eth_accounts': return [sender]
      case 'eth_chainId': return '0x1adb1'
      case 'eth_gasPrice': return '0x2'
      case 'eth_estimateGas': return '0xfde8'
      case 'eth_getBalance': return '0x' + (10n ** 18n + (9000n + 65_000n) * 2n - 1n).toString(16)
      default: throw new Error('Unexpected method ' + method)
    }
  })
  await assert.rejects(sendTransfer(wallet, source, destination, sender, 10n ** 18n, outbox), /balance must cover.*source gas fee/)
})

test('propagates an insufficient funds error from the wallet', async () => {
  const insufficientFunds = new Error('Insufficient funds for gas * price + value')
  const wallet = mockWallet(async ({ method }) => {
    switch (method) {
      case 'eth_accounts': return [sender]
      case 'eth_chainId': return '0x1adb1'
      case 'eth_gasPrice': return '0x1'
      case 'eth_estimateGas': return '0xfde8'
      case 'eth_getBalance': return '0x' + (10n ** 18n + 9000n + 65_000n).toString(16)
      case 'eth_sendTransaction': throw insufficientFunds
      default: throw new Error(method)
    }
  })
  await assert.rejects(sendTransfer(wallet, source, destination, sender, 10n ** 18n, outbox), insufficientFunds)
})

test('stops before requesting a signature when the wallet changed chains', async () => {
  const wallet = mockWallet(async ({ method }) => {
    if (method === 'eth_accounts') return [sender]
    if (method === 'eth_chainId') return '0x1'
    throw new Error('Unexpected method ' + method)
  })
  await assert.rejects(sendTransfer(wallet, source, destination, sender, 1n, outbox), /source chain changed/)
})

test('stops before signing if a different account became active during gas estimation', async () => {
  let estimated = false
  const wallet = mockWallet(async ({ method }) => {
    switch (method) {
      case 'eth_accounts': return estimated ? ['0x' + '22'.repeat(20), sender] : [sender]
      case 'eth_chainId': return '0x1adb1'
      case 'eth_gasPrice': return '0x1'
      case 'eth_getBalance': return '0xffffff'
      case 'eth_estimateGas':
        estimated = true
        return '0xfde8'
      default: throw new Error('Unexpected method ' + method)
    }
  })
  await assert.rejects(sendTransfer(wallet, source, destination, sender, 1n, outbox), /wallet account or source chain changed/)
})

test('includes each configured public shard RPC URL in the browser network metadata', () => {
  const config = parseConfig(testnetConfig)
  for (const shard of config.shards) {
    assert.equal(shard.rpcUrl, testnetConfig.shardRpcUpstreams[shard.chainId as keyof typeof testnetConfig.shardRpcUpstreams])
  }
  assert.equal(parseConfig({ name: '', rootRpcUpstream: '', shards: [] }).shards.length, 0)
  for (const rpcUrl of ['file:///tmp/rpc', 'https://user:password@rpc.example', 'https://rpc.example/#fragment']) {
    assert.throws(() => parseConfig({ ...testnetConfig, shardRpcUpstreams: { [source]: rpcUrl } }), /Shard RPC URL/)
  }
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
