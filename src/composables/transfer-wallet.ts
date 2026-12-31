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

export const walletReconnectHint = 'Disconnect this site in MetaMask, then reconnect and allow access to the selected shard.'
const labels = { connect: 'Connect MetaMask', switch: 'Switch Network', add: 'Add Network', send: 'Send' }
const pending = { connect: 'Connecting…', reconnect: 'Reconnecting…', switch: 'Switching Network…', add: 'Adding Network…', send: 'Sending…' }

export function walletErrorCode(reason: unknown) {
  const error = reason as { code?: number; data?: { originalError?: { code?: number } } } | null
  return error?.data?.originalError?.code ?? error?.code
}

export function useTransferWallet({ shards, name }: Pick<ReturnType<typeof getConfig>, 'shards' | 'name'>,
  findWallet = injectedWallet) {
  const state = reactive({ account: '', chainId: '', checking: true, action: null as keyof typeof pending | null })
  const source = ref(shards[0]?.chainId ?? '')
  const missing = ref('')
  const buttonAction = computed(() => {
    if (!state.account) return 'connect'
    if (state.chainId === source.value) return 'send'
    return missing.value === source.value ? 'add' : 'switch'
  })
  const buttonLabel = computed(() => state.checking ? 'Checking Wallet…'
    : state.action ? pending[state.action] : labels[buttonAction.value])
  let wallet: MetaMask | undefined
  let selected = false
  let accountRevision = 0
  let chainRevision = 0
  let disconnectRevision = 0
  let pendingApproval: { account?: string } | undefined

  function accountsChanged(accounts: unknown) {
    accountRevision++
    const account = firstAccount(accounts)
    if (pendingApproval) {
      // An empty event before the first grant only repeats the disconnected state.
      if (account || pendingApproval.account !== undefined) pendingApproval.account = account
      return
    }
    state.account = account
    if (!account) {
      missing.value = ''
      if (state.action !== 'reconnect') {
        selected = false
        followWalletChain()
      }
    }
  }

  function chainChanged(chain: unknown) {
    chainRevision++
    state.chainId = typeof chain === 'string' && /^0x[\da-f]+$/i.test(chain) ? BigInt(chain).toString() : ''
    if (state.chainId === missing.value) missing.value = ''
    if (!state.account || state.checking || state.action === 'connect') followWalletChain()
  }

  function disconnect() {
    disconnectRevision++
    pendingApproval = undefined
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

  function followWalletChain() {
    if (!selected) source.value = shards.find(shard => shard.chainId === state.chainId)?.chainId ?? shards[0]?.chainId ?? ''
  }

  async function refresh() {
    const provider = wallet
    if (!provider) return
    const accountVersion = accountRevision
    const chainVersion = chainRevision
    const [accounts, chain] = await Promise.allSettled([
      provider.request({ method: 'eth_accounts' }), provider.request({ method: 'eth_chainId' }),
    ])
    if (wallet !== provider) return
    if (chainVersion === chainRevision && chain.status === 'fulfilled') chainChanged(chain.value)
    if (accountVersion === accountRevision && accounts.status === 'fulfilled') accountsChanged(accounts.value)
    if (accounts.status === 'rejected' && accountVersion === accountRevision) throw accounts.reason
    if (chain.status === 'rejected' && chainVersion === chainRevision) throw chain.reason
  }

  async function confirmChain(provider: MetaMask, version: number) {
    if (wallet !== provider || version !== chainRevision) return
    try {
      const chain = await provider.request({ method: 'eth_chainId' })
      if (wallet === provider && version === chainRevision) chainChanged(chain)
    } catch (reason) {
      if (wallet !== provider || version !== chainRevision) return
      chainChanged('')
      throw reason
    }
  }

  async function authorize(provider: MetaMask, active: () => boolean) {
    const approval: { account?: string } = {}
    let version: number
    try {
      if (state.action === 'reconnect') {
        await provider.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })
        if (!active()) return
        accountsChanged([])
      }
      version = chainRevision
      pendingApproval = approval
      const granted = firstAccount(await provider.request({ method: 'eth_requestAccounts' }))
      if (!active()) return
      if (!granted || approval.account === '') {
        throw new Error('No account is connected. Check account access for this site in MetaMask.')
      }
      // Publish only an approved account, without a second eth_accounts read.
      state.account = approval.account ?? granted
    } catch (cause) {
      if (state.action === 'reconnect' && walletErrorCode(cause) !== 4001) {
        throw new Error('Network added, but reconnection failed. ' + walletReconnectHint, { cause })
      }
      throw cause
    } finally {
      pendingApproval = undefined
    }
    await confirmChain(provider, version)
  }

  async function initialize() {
    try {
      if (bind()) await refresh()
    } finally {
      state.checking = false
    }
    if (wallet && buttonAction.value === 'switch') await prepareSource()
  }

  async function switchSource(provider: MetaMask) {
    const chain = source.value
    if (!state.account || state.chainId === chain) return
    state.action = 'switch'
    const version = chainRevision
    try {
      await request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + BigInt(chain).toString(16) }] })
    } catch (reason) {
      if (walletErrorCode(reason) !== 4902) throw reason
      if (wallet === provider && state.account && state.chainId !== chain) missing.value = chain
      return
    }
    await confirmChain(provider, version)
  }

  async function prepareSource() {
    const shard = shards.find(item => item.chainId === source.value)
    const action = buttonAction.value
    if (state.checking || state.action || !shard || action === 'send') return
    const provider = bind()
    if (!provider) throw new Error('Open this page with the MetaMask extension enabled.')
    const session = disconnectRevision
    const active = () => wallet === provider && session === disconnectRevision
    state.action = action
    try {
      if (action === 'add') {
        if (!shard.rpcUrl) throw new Error('No RPC URL is configured for ' + shard.name + '.')
        const result = await request({ method: 'wallet_addEthereumChain', params: [{
          chainId: '0x' + BigInt(shard.chainId).toString(16), chainName: name + ' ' + shard.name,
          nativeCurrency: { name: 'QuarkChain', symbol: 'QKC', decimals: 18 },
          rpcUrls: [shard.rpcUrl], blockExplorerUrls: [shard.explorerUrl],
        }] })
        if (!active() || !state.account) return
        if (result !== null) throw new Error('MetaMask did not confirm the network was added.')
        missing.value = ''
        state.action = 'reconnect'
        selected = true
      }
      if (action === 'connect' || action === 'add') {
        await authorize(provider, active)
        if (!active()) return
      }
      await switchSource(provider)
    } finally {
      state.action = null
    }
  }

  async function selectSource(chain: string) {
    if (state.action || state.checking) return
    selected = true
    source.value = chain
    missing.value = ''
    if (state.account) await prepareSource()
  }

  return { state, source, buttonAction, buttonLabel, initialize, selectSource, prepareSource, refresh, request }
}
