import assert from 'node:assert/strict'
import test from 'node:test'
import { estimateDestinationFee, qkcUnits, sendTransfer, switchSource, type WalletProvider } from '../src/lib/transfer.ts'

const sender = '0x' + '11'.repeat(20)
const outbox = '0x000000000000000000000000000000514b430100'
const hash = '0x' + 'ab'.repeat(32)
const source = '110001'
const destination = '110002'

function mockWallet(request: WalletProvider['request']): WalletProvider {
  return { request, on() {}, removeListener() {} }
}

test('parses native QKC amounts down to one base unit', () => {
  assert.equal(qkcUnits('0.000000000000000001'), 1n)
  assert.equal(qkcUnits('1.123456789123456789'), 1123456789123456789n)
  for (const value of ['0', '-1', '1e2', '0.0000000000000000001', '9'.repeat(80)]) {
    assert.equal(qkcUnits(value), null)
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

test('propagates an insufficient funds error from the wallet', async () => {
  const insufficientFunds = new Error('Insufficient funds for gas * price + value')
  const wallet = mockWallet(async ({ method }) => {
    switch (method) {
      case 'eth_accounts': return [sender]
      case 'eth_chainId': return '0x1adb1'
      case 'eth_gasPrice': return '0x1'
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

test('requests only a switch when the selected source shard is unknown', async () => {
  const requests: string[] = []
  const unknownChain = Object.assign(new Error('Unknown chain'), { code: 4902 })
  const wallet = mockWallet(async ({ method, params }) => {
    requests.push(method)
    assert.deepEqual(params, [{ chainId: '0x1adb1' }])
    throw unknownChain
  })
  await assert.rejects(switchSource(wallet, source), unknownChain)
  assert.deepEqual(requests, ['wallet_switchEthereumChain'])
})
