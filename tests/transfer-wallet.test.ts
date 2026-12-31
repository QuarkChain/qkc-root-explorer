import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { EventEmitter } from 'node:events'
import { effectScope } from 'vue'
import { useTransferWallet, walletErrorCode, type MetaMask } from '../src/composables/transfer-wallet.ts'
import { parseConfig } from '../src/config.ts'
import testnet from '../config/testnet-config.json' with { type: 'json' }

const account = '0x' + '11'.repeat(20)
const config = parseConfig(testnet)
const first = '0x1adb1'
const third = '0x1adb3'
const fourth = '0x1adb4'
const eighth = '0x1adb8'

function mount(context: TestContext, provider: MetaMask) {
  const scope = effectScope()
  const transfer = scope.run(() => useTransferWallet(config, () => provider))!
  context.after(() => scope.stop())
  return { ...transfer, scope }
}

function fixture(context: TestContext) {
  const events = new EventEmitter()
  const prompts: string[] = []
  const wallet = {
    chain: first, accounts: [account], installed: new Set([first, fourth]),
    switchError: null as unknown, addError: null as unknown, switchOnAdd: false,
    authorized: new Set([first, fourth]), revokeError: null as unknown, connectError: null as unknown,
    chainOnConnect: '', accountOnConnect: account,
  }
  const provider: MetaMask = {
    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),
    async request({ method, params }) {
      if (method === 'eth_accounts') return wallet.accounts
      if (method === 'eth_chainId') return wallet.chain
      prompts.push(method)
      if (method === 'wallet_revokePermissions') {
        assert.deepEqual(params, [{ eth_accounts: {} }])
        if (wallet.revokeError) throw wallet.revokeError
        wallet.accounts = []
        wallet.authorized.clear()
        events.emit('accountsChanged', [])
        return null
      }
      if (method === 'eth_requestAccounts') {
        if (wallet.connectError) throw wallet.connectError
        if (!wallet.accounts.length) {
          wallet.accounts = [wallet.accountOnConnect]
          wallet.authorized = new Set(wallet.installed)
          if (wallet.chainOnConnect) wallet.chain = wallet.chainOnConnect
          events.emit('accountsChanged', wallet.accounts)
        }
        return wallet.accounts
      }
      if (method === 'eth_sendTransaction') {
        if (!wallet.authorized.has(wallet.chain)) throw { code: -32603, data: { originalError: { code: 4100 } } }
        return '0x' + 'ab'.repeat(32)
      }
      const { chainId } = params?.[0] as { chainId: string }
      if (method === 'wallet_switchEthereumChain') {
        if (wallet.switchError) throw wallet.switchError
        if (!wallet.installed.has(chainId)) throw { code: 4902 }
        wallet.chain = chainId
      } else if (method === 'wallet_addEthereumChain') {
        const number = chainId === first ? 1 : chainId === third ? 3 : 4
        assert.deepEqual(params, [{
          chainId: '0x1adb' + number, chainName: 'QuarkChain Testnet Shard 11000' + number,
          rpcUrls: ['https://rpc.testnet.quarkchain.io/shard/' + (number - 1)],
          blockExplorerUrls: ['https://shards.explorer.testnet.quarkchain.io:810' + number],
          nativeCurrency: { name: 'QuarkChain', symbol: 'QKC', decimals: 18 },
        }])
        if (wallet.addError) throw wallet.addError
        wallet.installed.add(chainId)
        if (wallet.switchOnAdd) {
          wallet.chain = chainId
          events.emit('chainChanged', chainId)
        }
      } else throw new Error('Unexpected request ' + method)
      return null
    },
  }
  return { ...mount(context, provider), wallet, prompts, events, provider }
}

for (const event of [undefined, [], [account]]) {
  test('first approval on shard 8 survives stale reads, accountsChanged=' + JSON.stringify(event), async context => {
    const transfer = fixture(context)
    transfer.wallet.accounts = []
    transfer.wallet.chain = eighth
    const calls: string[] = []
    const request = transfer.provider.request
    transfer.provider.request = async args => {
      calls.push(args.method)
      if (args.method === 'eth_requestAccounts') {
        if (event) transfer.events.emit('accountsChanged', event)
        return [account]
      }
      return request(args)
    }
    await transfer.initialize()
    assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
    await transfer.prepareSource()
    assert.equal(transfer.buttonLabel.value, 'Send')
    assert.equal(transfer.state.account, account)
    assert.equal(transfer.source.value, '110008')
    assert.deepEqual(calls, ['eth_accounts', 'eth_chainId', 'eth_requestAccounts', 'eth_chainId'])
    transfer.events.emit('accountsChanged', [])
    assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  })
}

test('account and chain changes during approval take precedence over a late result', async context => {
  const transfer = fixture(context)
  transfer.wallet.accounts = []
  await transfer.initialize()
  const next = '0x' + '22'.repeat(20)
  transfer.provider.request = async ({ method }) => {
    assert.equal(method, 'eth_requestAccounts')
    transfer.events.emit('accountsChanged', [next])
    transfer.events.emit('chainChanged', eighth)
    return [account]
  }
  await transfer.prepareSource()
  assert.equal(transfer.state.account, next)
  assert.equal(transfer.source.value, '110008')
  assert.equal(transfer.buttonLabel.value, 'Send')
})

test('an empty approval does not silently return to the connection prompt', async context => {
  const transfer = fixture(context)
  transfer.wallet.accounts = []
  transfer.wallet.chain = eighth
  await transfer.initialize()
  const request = transfer.provider.request
  // A stale passive read must not turn an empty approval into a successful connection.
  transfer.wallet.accounts = [account]
  transfer.provider.request = async args => args.method === 'eth_requestAccounts' ? [] : request(args)
  await assert.rejects(transfer.prepareSource(), /No account is connected/)
  assert.equal(transfer.state.account, '')
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
})

test('an early account event cannot complete a pending or rejected approval', async context => {
  const transfer = fixture(context)
  transfer.wallet.accounts = []
  await transfer.initialize()
  let reject!: (error: unknown) => void
  const prompt = new Promise<never>((_, fail) => { reject = fail })
  let prompts = 0
  transfer.provider.request = async ({ method }) => {
    assert.equal(method, 'eth_requestAccounts')
    prompts++
    transfer.events.emit('accountsChanged', [account])
    return prompt
  }
  const pending = transfer.prepareSource()
  await transfer.prepareSource()
  const before = [transfer.buttonLabel.value, transfer.state.account]
  reject({ code: 4001 })
  await assert.rejects(pending, { code: 4001 })
  assert.deepEqual(before, ['Connecting…', ''])
  assert.equal(prompts, 1)
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  assert.equal(transfer.state.account, '')
})

test('a confirmed switch does not overwrite wallet events with stale account and chain reads', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  const next = '0x' + '22'.repeat(20)
  const request = transfer.provider.request
  transfer.provider.request = async args => {
    if (args.method === 'wallet_switchEthereumChain') {
      transfer.events.emit('chainChanged', eighth)
      transfer.events.emit('accountsChanged', [next])
      return null
    }
    return request(args)
  }
  await transfer.selectSource('110008')
  assert.equal(transfer.state.account, next)
  assert.equal(transfer.state.chainId, '110008')
  assert.equal(transfer.buttonLabel.value, 'Send')
})

test('a delayed permission reset during reauthorization does not discard the new grant', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  await transfer.selectSource('110003')
  const request = transfer.provider.request
  const next = '0x' + '22'.repeat(20)
  transfer.provider.request = async args => {
    if (args.method === 'eth_requestAccounts') {
      transfer.events.emit('accountsChanged', [])
      return [next]
    }
    return request(args)
  }
  await transfer.prepareSource()
  assert.equal(transfer.state.account, next)
  assert.equal(transfer.state.chainId, '110003')
  assert.equal(transfer.buttonLabel.value, 'Send')
})

for (const event of ['disconnect', 'accountsChanged']) {
  test('losing wallet access during network addition stops follow-up prompts, event=' + event, async context => {
    const transfer = fixture(context)
    await transfer.initialize()
    await transfer.selectSource('110003')
    const request = transfer.provider.request
    transfer.provider.request = async args => {
      const result = await request(args)
      if (args.method === 'wallet_addEthereumChain') transfer.events.emit(event, [])
      return result
    }
    await transfer.prepareSource()
    assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain'])
    assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  })
}

test('a chain read failure after approval does not report a failed reconnection', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  await transfer.selectSource('110003')
  const request = transfer.provider.request
  transfer.provider.request = async args => {
    if (args.method === 'eth_chainId') throw new Error('Network unavailable')
    return request(args)
  }
  await assert.rejects(transfer.prepareSource(), /Network unavailable/)
  assert.equal(transfer.state.account, account)
  assert.equal(transfer.buttonLabel.value, 'Switch Network')
})

test('the current shard is shown before the first approval and preserved after rejection', async context => {
  const transfer = fixture(context)
  transfer.wallet.accounts = []
  transfer.wallet.chain = eighth
  transfer.wallet.connectError = { code: 4001 }
  await transfer.initialize()
  assert.equal(transfer.source.value, '110008')
  await assert.rejects(transfer.prepareSource(), { code: 4001 })
  assert.equal(transfer.source.value, '110008')
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  assert.deepEqual(transfer.prompts, ['eth_requestAccounts'])
})

test('restores the active shard silently and switches between installed shards without connecting again', async context => {
  const transfer = fixture(context)
  transfer.wallet.chain = fourth
  await transfer.initialize()
  assert.equal(transfer.source.value, '110004')
  assert.deepEqual(transfer.prompts, [])
  for (const chain of ['110001', '110004']) {
    await transfer.selectSource(chain)
    assert.equal(transfer.state.chainId, chain)
    assert.equal(transfer.buttonLabel.value, 'Send')
  }
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_switchEthereumChain'])
})

test('a fresh connection follows the current wallet shard after manually disconnecting', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  await transfer.selectSource('110004')
  transfer.wallet.accounts = []
  transfer.events.emit('accountsChanged', [])
  transfer.wallet.chain = eighth
  transfer.events.emit('chainChanged', eighth)
  assert.equal(transfer.source.value, '110008')
  await transfer.prepareSource()
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'eth_requestAccounts'])
})

test('startup retains the authorized account when only the chain read fails', async context => {
  const transfer = fixture(context)
  const request = transfer.provider.request
  transfer.provider.request = async args => {
    if (args.method === 'eth_chainId') throw new Error('Network unavailable')
    return request(args)
  }
  await assert.rejects(transfer.initialize(), /Network unavailable/)
  assert.equal(transfer.state.account, account)
  assert.equal(transfer.buttonLabel.value, 'Switch Network')
  assert.deepEqual(transfer.prompts, [])
})

test('an existing connection on another network switches to the default shard on entry', async context => {
  const transfer = fixture(context)
  transfer.wallet.chain = '0x1'
  await transfer.initialize()
  assert.equal(transfer.state.account, account)
  assert.equal(transfer.wallet.chain, first)
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain'])
})

for (const connected of [true, false]) {
  test('the missing default waits for Add Network before reconnecting, connected=' + connected, async context => {
    const transfer = fixture(context)
    transfer.wallet.chain = '0x1'
    transfer.wallet.installed.delete(first)
    if (!connected) transfer.wallet.accounts = []
    await transfer.initialize()
    if (!connected) {
      assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
      assert.deepEqual(transfer.prompts, [])
      await transfer.prepareSource()
    }
    const expected = connected ? ['wallet_switchEthereumChain'] : ['eth_requestAccounts', 'wallet_switchEthereumChain']
    assert.deepEqual(transfer.prompts, expected)
    assert.equal(transfer.buttonLabel.value, 'Add Network')
    await transfer.prepareSource()
    assert.deepEqual(transfer.prompts, [...expected, 'wallet_addEthereumChain', 'wallet_revokePermissions',
      'eth_requestAccounts', 'wallet_switchEthereumChain'])
    assert.equal(transfer.wallet.chain, first)
    assert.equal(transfer.buttonLabel.value, 'Send')
  })
}

test('retains a shard selected before connecting and waits for the connect click', async context => {
  const transfer = fixture(context)
  transfer.wallet.accounts = []
  await transfer.initialize()
  await transfer.selectSource('110004')
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  assert.deepEqual(transfer.prompts, [])
  await transfer.prepareSource()
  assert.deepEqual(transfer.prompts, ['eth_requestAccounts', 'wallet_switchEthereumChain'])
  assert.equal(transfer.wallet.chain, fourth)
  assert.equal(transfer.buttonLabel.value, 'Send')
})

for (const switchOnAdd of [false, true]) {
  test('reconnects immediately after adding a chain with switchOnAdd=' + switchOnAdd, async context => {
    const transfer = fixture(context)
    transfer.wallet.installed.delete(fourth)
    transfer.wallet.switchOnAdd = switchOnAdd
    await transfer.initialize()
    await transfer.selectSource('110004')
    assert.equal(transfer.buttonLabel.value, 'Add Network')
    assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain'])
    await transfer.prepareSource()
    assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain',
      'wallet_revokePermissions', 'eth_requestAccounts', ...(switchOnAdd ? [] : ['wallet_switchEthereumChain'])])
    assert.equal(transfer.wallet.chain, fourth)
    assert.equal(transfer.buttonLabel.value, 'Send')
    transfer.scope.stop()
    const reopened = mount(context, transfer.provider)
    await reopened.initialize()
    assert.equal(reopened.source.value, '110004')
    assert.equal(reopened.buttonLabel.value, 'Send')
    assert.equal(transfer.prompts.filter(method => method === 'eth_requestAccounts').length, 1)
    await reopened.request({ method: 'eth_sendTransaction', params: [{ from: account }] })
  })
}

test('canceled or pending switches never request an addition, and allow retry', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  for (const code of [4001, -32002]) {
    transfer.wallet.switchError = { code }
    await assert.rejects(transfer.selectSource('110004'), { code })
    assert.equal(transfer.buttonLabel.value, 'Switch Network')
  }
  transfer.wallet.switchError = null
  await transfer.prepareSource()
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, Array(3).fill('wallet_switchEthereumChain'))
})

test('adding 3 reconnects the site once and restores the source if MetaMask reset to 1', async context => {
  const transfer = fixture(context)
  transfer.wallet.switchOnAdd = true
  transfer.wallet.chainOnConnect = first
  transfer.wallet.accountOnConnect = '0x' + '22'.repeat(20)
  await transfer.initialize()
  await transfer.selectSource('110004')
  await transfer.selectSource('110003')
  await transfer.prepareSource()
  assert.equal(transfer.state.chainId, '110003')
  assert.equal(transfer.source.value, '110003')
  assert.equal(transfer.state.account, transfer.wallet.accountOnConnect)
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_switchEthereumChain',
    'wallet_addEthereumChain', 'wallet_revokePermissions',
    'eth_requestAccounts', 'wallet_switchEthereumChain'])
})

test('canceling the switch after reconnect only retries the switch', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  await transfer.selectSource('110003')
  transfer.wallet.switchError = { code: 4001 }
  await assert.rejects(transfer.prepareSource(), { code: 4001 })
  assert.equal(transfer.buttonLabel.value, 'Switch Network')
  assert.equal(transfer.wallet.authorized.has(third), true)
  transfer.wallet.switchError = null
  await transfer.prepareSource()
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain',
    'wallet_revokePermissions', 'eth_requestAccounts', 'wallet_switchEthereumChain', 'wallet_switchEthereumChain'])
})

test('canceling reconnection leaves the site disconnected and retry only asks for accounts', async context => {
  const transfer = fixture(context)
  transfer.wallet.connectError = { code: 4001 }
  transfer.wallet.switchOnAdd = true
  await transfer.initialize()
  await transfer.selectSource('110003')
  await assert.rejects(transfer.prepareSource(), { code: 4001 })
  assert.equal(transfer.state.account, '')
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  transfer.scope.stop()
  const reopened = mount(context, transfer.provider)
  await reopened.initialize()
  assert.equal(reopened.buttonLabel.value, 'Connect MetaMask')
  await reopened.selectSource('110003')
  transfer.wallet.connectError = null
  await reopened.prepareSource()
  assert.equal(reopened.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain',
    'wallet_revokePermissions', 'eth_requestAccounts', 'eth_requestAccounts'])
})

for (const switchOnAdd of [false, true]) {
  test('failed disconnection stops after one attempt and explains manual recovery, switchOnAdd=' + switchOnAdd, async context => {
    const transfer = fixture(context)
    transfer.wallet.switchOnAdd = switchOnAdd
    transfer.wallet.revokeError = { code: -32603 }
    await transfer.initialize()
    await transfer.selectSource('110003')
    await assert.rejects(transfer.prepareSource(), /Disconnect this site in MetaMask, then reconnect/)
    await transfer.refresh()
    assert.equal(transfer.buttonLabel.value, switchOnAdd ? 'Send' : 'Switch Network')
    assert.equal(transfer.state.account, account)
    assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_revokePermissions'])
  })
}

test('failed authorization after adding a shard stops at Connect MetaMask', async context => {
  const transfer = fixture(context)
  transfer.wallet.connectError = { code: -32603 }
  await transfer.initialize()
  await transfer.selectSource('110003')
  await assert.rejects(transfer.prepareSource(), /reconnection failed/)
  await transfer.refresh()
  assert.equal(transfer.state.account, '')
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain',
    'wallet_revokePermissions', 'eth_requestAccounts'])
})

test('a wrapped 4100 on send leaves the connection intact and never resends automatically', async context => {
  const transfer = fixture(context)
  transfer.wallet.authorized.delete(fourth)
  await transfer.initialize()
  await transfer.selectSource('110004')
  await assert.rejects(transfer.request({ method: 'eth_sendTransaction', params: [{ from: account }] }),
    error => walletErrorCode(error) === 4100)
  await transfer.refresh()
  assert.equal(transfer.state.account, account)
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'eth_sendTransaction'])
})

test('a 4100 while switching only retries the switch', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  transfer.wallet.switchError = { code: 4100 }
  await assert.rejects(transfer.selectSource('110004'), { code: 4100 })
  assert.equal(transfer.buttonLabel.value, 'Switch Network')
  transfer.wallet.switchError = null
  await transfer.prepareSource()
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_switchEthereumChain'])
})

test('a failed network addition never revokes or requests account permissions', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  await transfer.selectSource('110003')
  for (const code of [4100, -32602]) {
    transfer.wallet.addError = { code }
    await assert.rejects(transfer.prepareSource(), { code })
    assert.equal(transfer.buttonLabel.value, 'Add Network')
    assert.equal(transfer.state.account, account)
  }
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_addEthereumChain'])
})

test('a wrapped 4902 offers addition, cancellation leaves it available only for that selection', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  transfer.wallet.switchError = { code: -32603, data: { originalError: { code: 4902 } } }
  await transfer.selectSource('110004')
  transfer.wallet.addError = { code: 4001 }
  await assert.rejects(transfer.prepareSource(), { code: 4001 })
  assert.equal(transfer.buttonLabel.value, 'Add Network')
  await transfer.selectSource('110001')
  assert.equal(transfer.buttonLabel.value, 'Send')
  assert.deepEqual(transfer.prompts, ['wallet_switchEthereumChain', 'wallet_addEthereumChain'])
})

test('wallet events override stale startup reads and are removed on disposal', async context => {
  const transfer = fixture(context)
  const initializing = transfer.initialize()
  const next = '0x' + '22'.repeat(20)
  transfer.events.emit('accountsChanged', [next])
  transfer.events.emit('chainChanged', fourth)
  await initializing
  assert.equal(transfer.state.account, next)
  assert.equal(transfer.source.value, '110004')
  transfer.events.emit('chainChanged', first)
  assert.equal(transfer.buttonLabel.value, 'Switch Network')
  transfer.events.emit('disconnect')
  assert.equal(transfer.buttonLabel.value, 'Connect MetaMask')
  assert.deepEqual(transfer.prompts, [])
  transfer.scope.stop()
  assert.deepEqual(transfer.events.eventNames(), [])
})

test('a wallet change after the final RPC snapshot stops the old draft before the signature prompt', async context => {
  const transfer = fixture(context)
  await transfer.initialize()
  const tx = { from: account, chainId: first }
  const submit = () => transfer.request({ method: 'eth_sendTransaction', params: [tx] })
  transfer.events.emit('accountsChanged', ['0x' + '22'.repeat(20)])
  await assert.rejects(submit(), /account or source chain changed/)
  transfer.events.emit('accountsChanged', [account])
  transfer.events.emit('chainChanged', fourth)
  await assert.rejects(submit(), /account or source chain changed/)
  transfer.events.emit('disconnect')
  await assert.rejects(submit(), /account or source chain changed/)
  assert.deepEqual(transfer.prompts, [])
})
