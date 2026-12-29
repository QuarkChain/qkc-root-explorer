import { onMounted, onUnmounted, reactive, readonly } from 'vue'
import { useNotification } from 'naive-ui'
import { firstAccount, sendTransfer, switchSource, type WalletProvider } from '../lib/transfer.ts'
import type { Transfer } from '../lib/xshard.ts'

interface TransferDraft {
  source: string
  destination: string
  amount: bigint
}

type WalletAction = 'connect' | 'switch' | 'send'
export type TransferWallet = ReturnType<typeof useTransferWallet>

export function useTransferWallet() {
  const state = reactive({ account: '', chainId: '', checking: true, action: null as WalletAction | null })
  const notification = useNotification()
  let wallet: WalletProvider | undefined
  let accountRevision = 0
  let chainRevision = 0

  function chainChanged(chainId: unknown) {
    chainRevision++
    state.chainId = typeof chainId === 'string' && /^0x[\da-f]+$/i.test(chainId) ? BigInt(chainId).toString() : ''
  }

  function accountsChanged(accounts: unknown) {
    accountRevision++
    state.account = firstAccount(accounts)
  }
  function disconnected() {
    accountsChanged([])
    chainChanged('')
  }

  function bind(provider: WalletProvider) {
    if (wallet) return
    wallet = provider
    state.checking = true
    provider.on('accountsChanged', accountsChanged)
    provider.on('chainChanged', chainChanged)
    provider.on('disconnect', disconnected)
    // Restore an existing permission without opening a MetaMask prompt.
    const initialAccount = accountRevision
    void provider.request({ method: 'eth_accounts' })
      .then(accounts => {
        if (wallet === provider && initialAccount === accountRevision) accountsChanged(accounts)
      }).catch(() => {}).finally(() => {
        if (wallet === provider) state.checking = false
      })
    void syncWalletChain(provider).catch(() => {})
  }

  function announce(event: Event) {
    const detail = (event as CustomEvent).detail
    if (detail?.info?.rdns === 'io.metamask') bind(detail.provider)
  }
  function discover() {
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    const { ethereum } = window as Window & { ethereum?: WalletProvider & { isMetaMask?: boolean } }
    if (ethereum?.isMetaMask) bind(ethereum)
  }

  onMounted(() => {
    window.addEventListener('eip6963:announceProvider', announce)
    discover()
    if (!wallet) state.checking = false
  })
  onUnmounted(() => {
    window.removeEventListener('eip6963:announceProvider', announce)
    wallet?.removeListener('accountsChanged', accountsChanged)
    wallet?.removeListener('chainChanged', chainChanged)
    wallet?.removeListener('disconnect', disconnected)
    wallet = undefined
  })

  function showError(title: string, reason: unknown, chain?: string) {
    const issue = reason as { code?: number; message?: string; data?: { originalError?: { code?: number } } } | null
    if (issue?.code === 4001) {
      notification.info({ title: 'Request canceled', content: 'The request was canceled in MetaMask.', duration: 4500 })
    } else if (chain && (issue?.code === 4902 || issue?.data?.originalError?.code === 4902)) {
      notification.error({
        title: 'Shard ' + chain + ' is not configured in MetaMask',
        content: 'Add the shard network in MetaMask using its RPC URL and chain ID, then try again.',
        duration: 10000,
      })
    } else if (issue?.code === 4100) {
      notification.info({
        title: 'Wallet authorization required',
        content: 'Authorize this site in MetaMask, then try again.',
        duration: 8000,
      })
    } else {
      notification.error({ title, content: issue?.message || 'Check MetaMask and try again.', duration: 8000 })
    }
  }

  async function syncWalletChain(provider: WalletProvider) {
    const revision = chainRevision
    const chain = await provider.request({ method: 'eth_chainId' })
    if (wallet === provider && revision === chainRevision) chainChanged(chain)
  }

  async function connectWallet() {
    if (!wallet) discover()
    const provider = wallet
    if (!provider) {
      notification.info({
        title: 'MetaMask is unavailable',
        content: 'Open this page in a browser with MetaMask enabled, then try connecting again.',
        duration: 8000,
      })
      return
    }
    state.action = 'connect'
    try {
      const revision = accountRevision
      const accounts = await provider.request({ method: 'eth_requestAccounts' })
      if (wallet !== provider) return
      if (revision === accountRevision) accountsChanged(accounts)
      await syncWalletChain(provider)
    } catch (reason) {
      showError('Could not connect MetaMask', reason)
    } finally {
      state.action = null
    }
  }

  async function submit(readDraft: () => TransferDraft | undefined, outbox: string): Promise<Transfer | undefined> {
    if (state.action) return
    if (!state.account) {
      await connectWallet()
      return
    }
    const draft = readDraft()
    const provider = wallet
    if (!draft || !provider) return
    const { source, destination, amount } = draft
    const sender = state.account
    state.action = 'send'
    try {
      await syncWalletChain(provider)
      if (wallet !== provider) return
      const current = readDraft()
      if (current?.source !== source || current.destination !== destination || state.account.toLowerCase() !== sender.toLowerCase()) {
        throw new Error('The wallet account or selected shards changed. Review the transfer and try again.')
      }
      if (state.chainId !== source) {
        state.action = 'switch'
        await switchSource(provider, source)
        await syncWalletChain(provider)
        if (wallet !== provider) return
        state.action = 'send'
      }
      const hash = await sendTransfer(provider, source, destination, sender, amount, outbox)
      notification.success({
        title: 'Transaction submitted',
        content: 'The transfer was submitted on shard ' + source + ' and is awaiting confirmation.',
        duration: 6500,
      })
      return {
        source, destination, hash: hash.toLowerCase(), amount: amount.toString(),
        from: sender.toLowerCase(), to: sender.toLowerCase(), timestamp: Math.floor(Date.now() / 1000),
      }
    } catch (reason) {
      const title = state.action === 'switch' ? 'Could not switch to the source shard' : 'Could not submit the transaction'
      showError(title, reason, source)
    } finally {
      state.action = null
    }
  }

  return { state: readonly(state), submit }
}
