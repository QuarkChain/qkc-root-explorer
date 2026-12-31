import assert from 'node:assert/strict'
import test from 'node:test'
import { shardAddressUrl, transferPerspective } from '../src/lib/transfer-display.ts'

const sender = '0xaabbccddeeff0011223344556677889900112233'
const recipient = '0x' + '22'.repeat(20)

test('shows the direction and counterparty from the connected account’s perspective', () => {
  const transfer = { from: sender, to: recipient, source: '110001', destination: '110003' }
  assert.deepEqual(transferPerspective(transfer, sender.toUpperCase()), {
    direction: 'outgoing', label: 'OUT', counterpartyLabel: 'To', counterparty: recipient, counterpartyChain: '110003',
  })
  assert.deepEqual(transferPerspective(transfer, recipient), {
    direction: 'incoming', label: 'IN', counterpartyLabel: 'From', counterparty: sender, counterpartyChain: '110001',
  })
  assert.deepEqual(transferPerspective({ ...transfer, to: sender.toUpperCase() }, sender), {
    direction: 'self', label: 'SELF', counterpartyLabel: 'Your Address', counterparty: sender.toUpperCase(), counterpartyChain: '110003',
  })
  const shards = [
    { chainId: '110001', explorerUrl: 'https://source.example' },
    { chainId: '110003', explorerUrl: 'https://destination.example' },
  ]
  for (const [account, expected] of [
    [sender, 'https://destination.example/address/' + recipient],
    [recipient, 'https://source.example/address/' + sender],
  ]) {
    const perspective = transferPerspective(transfer, account)
    assert.equal(shardAddressUrl(shards, perspective.counterpartyChain, perspective.counterparty), expected)
  }
  assert.equal(shardAddressUrl(shards, 'unknown', sender), undefined)
})
