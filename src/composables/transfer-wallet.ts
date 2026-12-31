import { computed, onScopeDispose, reactive, ref } from 'vue'
import type { getConfig } from '../config.ts'

export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
}

export interface MetaMask extends WalletProvider {
  isMetaMask?: boolean
  on(event: string, listener: (value: unknown) => void): void
  removeListener(event: string, listener: (value: unknown) => void): void
}

export function firstAccount(accounts: unknown): string {
  const account = Array.isArray(accounts) && accounts[0]
  return typeof account === 'string' && /^0x[\da-f]{40}$/i.test(account) ? account : ''
}

function injectedWallet() {
  const { ethereum } = window as Window & { ethereum?: MetaMask }
  return ethereum?.isMetaMask ? ethereum : undefined
}

const labels = { connect: 'Connect MetaMask', reconnect: 'Retry connection', switch: 'Switch network', add: 'Add network', send: 'Send' }
const pending = { connect: 'Connecting…', reconnect: 'Reconnecting…', switch: 'Switching network…', add: 'Adding network…', send: 'Sending…' }

export function walletErrorCode(reason: unknown) {
  const error = reason as { code?: number; data?: { originalError?: { code?: number } } } | null
  return error?.data?.originalError?.code ?? error?.code
}

export function useTransferWallet({ shards, name }: Pick<ReturnType<typeof getConfig>, 'shards' | 'name'>,
  findWallet = injectedWallet) {
  const state = reactive({ account: '', chainId: '', checking: true, action: null as keyof typeof pending | null })
  const source = ref(shards[0]?.chainId ?? '')
  const missing = ref('')
  const retryDisconnect = ref(false)
  const buttonAction = computed(() => {
    if (!state.account) return 'connect'
    if (retryDisconnect.value) return 'reconnect'
    if (state.chainId === source.value) return 'send'
    return missing.value === source.value ? 'add' : 'switch'
  })
  const buttonLabel = computed(() => state.checking ? 'Checking wallet…'
    : state.action ? pending[state.action] : labels[buttonAction.value])
  let wallet: MetaMask | undefined
  let selected = false
  let accountRevision = 0
  let chainRevision = 0

  function accountsChanged(accounts: unknown) {
    accountRevision++
    state.account = firstAccount(accounts)
    if (!state.account) {
      missing.value = ''
      retryDisconnect.value = false
    }
  }

  function chainChanged(chain: unknown) {
    chainRevision++
    state.chainId = typeof chain === 'string' && /^0x[\da-f]+$/i.test(chain) ? BigInt(chain).toString() : ''
    if (state.chainId === missing.value) missing.value = ''
  }

  function disconnect() {
    accountsChanged([])
    chainChanged('')
  }

  function bind() {
    if (wallet) return wallet
    wallet = findWallet()
    wallet?.on('accountsChanged', accountsChanged)
    wallet?.on('chainChanged', chainChanged)
    wallet?.on('disconnect', disconnect)
    return wallet
  }

  onScopeDispose(() => {
    wallet?.removeListener('accountsChanged', accountsChanged)
    wallet?.removeListener('chainChanged', chainChanged)
    wallet?.removeListener('disconnect', disconnect)
    wallet = undefined
  })

  async function request(args: Parameters<WalletProvider['request']>[0]) {
    if (!wallet) throw new Error('Connect MetaMask before sending.')
    if (args.method === 'eth_sendTransaction') {
      // A provider event may be newer than the final eth_accounts or eth_chainId response.
      const tx = args.params?.[0] as { from?: string; chainId?: string } | undefined
      if (!state.account || tx?.from?.toLowerCase() !== state.account.toLowerCase() ||
          state.chainId !== source.value || (tx.chainId && BigInt(tx.chainId).toString() !== state.chainId)) {
        throw new Error('The wallet account or source chain changed. Review the transfer and try again.')
      }
    }
    return wallet.request(args)
  }

  async function refresh() {
    const provider = wallet
    if (!provider) return
    const accountVersion = accountRevision
    const chainVersion = chainRevision
    const [accounts, chain] = await Promise.all([
      provider.request({ method: 'eth_accounts' }), provider.request({ method: 'eth_chainId' }),
    ])
    if (wallet !== provider) return
    if (accountVersion === accountRevision) accountsChanged(accounts)
    if (chainVersion === chainRevision) chainChanged(chain)
    if ((state.checking || state.action === 'connect') && !selected && state.account &&
        shards.some(shard => shard.chainId === state.chainId)) {
      source.value = state.chainId
    }
  }

  async function initialize() {
    try {
      if (bind()) await refresh()
    } finally {
      state.checking = false
    }
    if (wallet && buttonAction.value === 'switch') await prepareSource()
  }

  async function switchSource(provider: MetaMask, chain: string) {
    if (wallet !== provider || source.value !== chain || !state.account) return
    if (state.chainId === chain) return
    state.action = 'switch'
    try {
      await request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + BigInt(chain).toString(16) }] })
    } catch (reason) {
      if (walletErrorCode(reason) !== 4902) throw reason
      missing.value = chain
      return
    }
    if (wallet === provider) await refresh()
  }

  async function prepareSource() {
    const shard = shards.find(item => item.chainId === source.value)
    const action = buttonAction.value
    if (state.checking || state.action || !shard || action === 'send') return
    const provider = bind()
    if (!provider) throw new Error('Open this page with the MetaMask extension enabled.')
    state.action = action
    try {
      if (action === 'add') {
        if (!shard.rpcUrl) throw new Error('No RPC URL is configured for ' + shard.name + '.')
        const result = await request({ method: 'wallet_addEthereumChain', params: [{
          chainId: '0x' + BigInt(shard.chainId).toString(16), chainName: name + ' ' + shard.name,
          nativeCurrency: { name: 'QuarkChain', symbol: 'QKC', decimals: 18 },
          rpcUrls: [shard.rpcUrl], blockExplorerUrls: [shard.explorerUrl],
        }] })
        if (wallet !== provider) return
        if (result !== null) throw new Error('MetaMask did not confirm the network was added.')
        missing.value = ''
      }
      if (action === 'add' || action === 'reconnect') {
        state.action = 'reconnect'
        selected = true
        if (state.account) {
          try {
            await request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })
          } catch (cause) {
            if (wallet === provider && state.account) retryDisconnect.value = true
            throw new Error('Could not disconnect MetaMask. Select Retry connection to try again.', { cause })
          }
          if (wallet !== provider) return
          accountsChanged([])
        }
      }
      if (action === 'connect' || action === 'add' || action === 'reconnect') {
        await request({ method: 'eth_requestAccounts' })
        if (wallet !== provider) return
        await refresh()
      }
      await switchSource(provider, shard.chainId)
    } finally {
      state.action = null
    }
  }

  async function selectSource(chain: string) {
    if (state.action || state.checking) return
    selected = true
    source.value = chain
    missing.value = ''
    if (state.account && !retryDisconnect.value) await prepareSource()
  }

  return { state, source, buttonAction, buttonLabel, initialize, selectSource, prepareSource, refresh, request }
}
