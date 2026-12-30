<script lang="ts">
import { fetchShardJson } from '../lib/shard-json.ts'
import { formatUnits } from 'ethers'

export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on(event: string, listener: (value: unknown) => void): void
  removeListener(event: string, listener: (value: unknown) => void): void
}

export function qkcUnits(text: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{0,18}))?$/.exec(text.trim())
  if (!match || match[1].length > 78) return null
  const value = BigInt(match[1]) * 10n ** 18n + BigInt((match[2] ?? '').padEnd(18, '0'))
  return value > 0n && value < 2n ** 256n ? value : null
}

export function firstAccount(accounts: unknown): string {
  const account = Array.isArray(accounts) && accounts[0]
  return typeof account === 'string' && /^0x[\da-f]{40}$/i.test(account) ? account : ''
}

async function shardQuantity(chain: string, method: string, params: unknown[], signal: AbortSignal): Promise<bigint> {
  const { result, error } = await fetchShardJson('/shards/' + chain + '/rpc', signal, {
    jsonrpc: '2.0', id: 1, method, params,
  })
  if (typeof result !== 'string' || !/^0x[0-9a-f]+$/i.test(result)) {
    throw new Error('Invalid shard RPC response' + (error?.message ? ': ' + error.message : ''))
  }
  return BigInt(result)
}

export function shardBalance(chain: string, address: string, signal: AbortSignal): Promise<bigint> {
  return shardQuantity(chain, 'eth_getBalance', [address, 'latest'], signal)
}

export function shardGasPrice(chain: string, signal: AbortSignal): Promise<bigint> {
  return shardQuantity(chain, 'eth_gasPrice', [], signal)
}

function quantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x[\da-f]+$/i.test(value)) throw new Error('Invalid wallet RPC response.')
  return BigInt(value)
}

const hex = (value: bigint) => '0x' + value.toString(16)
const word = (value: bigint) => value.toString(16).padStart(64, '0')
const DESTINATION_GAS = 9000n
const insufficientTransferBalance = 'Your balance must cover the transfer amount, the destination fee, and the source gas fee.'

export function destinationFeeAtGasPrice(gasPrice: bigint) {
  return { gas: DESTINATION_GAS, gasPrice, fee: DESTINATION_GAS * gasPrice }
}

function transferTransaction(source: string, destination: string, account: string, amount: bigint,
  outbox: string, quote: ReturnType<typeof destinationFeeAtGasPrice>) {
  const value = amount + quote.fee
  if (value >= 2n ** 256n) throw new Error('Amount plus destination gas exceeds the transfer limit.')
  // send(uint256,address,uint256,uint64,bool,bytes), a move to the same account with empty data.
  const args = [BigInt(destination), BigInt(account), amount, quote.gas, 1n, 192n, 0n]
  return { from: account, to: outbox, value: hex(value), gasPrice: hex(quote.gasPrice),
    data: '0xf7f7c1c9' + args.map(word).join(''), chainId: hex(BigInt(source)) }
}

export async function estimateDestinationFee(wallet: WalletProvider) {
  return destinationFeeAtGasPrice(quantity(await wallet.request({ method: 'eth_gasPrice' })))
}

export async function switchSource(wallet: WalletProvider, source: string) {
  const chainId = hex(BigInt(source))
  await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
}

export async function sendTransfer(wallet: WalletProvider, source: string, destination: string, account: string,
  amount: bigint, outbox: string) {
  if (source === destination || !firstAccount([account]) || amount <= 0n) throw new Error('Invalid transfer.')
  async function checkWallet() {
    const [chain, accounts] = await Promise.all([
      wallet.request({ method: 'eth_chainId' }), wallet.request({ method: 'eth_accounts' }),
    ])
    if (quantity(chain) !== BigInt(source) || firstAccount(accounts).toLowerCase() !== account.toLowerCase()) {
      throw new Error('The wallet account or source chain changed. Review the transfer and try again.')
    }
  }
  await checkWallet()
  const [quote, balance] = await Promise.all([
    estimateDestinationFee(wallet),
    wallet.request({ method: 'eth_getBalance', params: [account, 'latest'] }).then(quantity),
  ])
  const tx = transferTransaction(source, destination, account, amount, outbox, quote)
  const value = amount + quote.fee
  if (value > balance) throw new Error(insufficientTransferBalance)
  const sourceGas = quantity(await wallet.request({ method: 'eth_estimateGas', params: [tx] }))
  if (value + sourceGas * quote.gasPrice > balance) throw new Error(insufficientTransferBalance)
  await checkWallet()
  const hash = await wallet.request({ method: 'eth_sendTransaction', params: [tx] })
  if (typeof hash !== 'string' || !/^0x[\da-f]{64}$/i.test(hash)) {
    throw new Error('MetaMask returned no transaction hash. Check wallet activity before sending again.')
  }
  return hash
}
</script>

<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { NConfigProvider, NPopover, NSelect, useNotification } from 'naive-ui'
import { getConfig } from '../config.ts'
import { explorerTheme } from '../theme.ts'
import { integer, qkcAmount, shortHash } from '../lib/format.ts'
import Icon from '../components/Icon.vue'
import TransferHistory from '../components/TransferHistory.vue'

const { shards, xShardOutboxAddress } = getConfig()
const transferAvailable = !!xShardOutboxAddress && shards.length > 1
const history = useTemplateRef('history')
type WalletAction = 'connect' | 'switch' | 'send'

const walletState = reactive({ account: '', chainId: '', checking: true, action: null as WalletAction | null })
const notification = useNotification()
let wallet: WalletProvider | undefined
let accountRevision = 0
let chainRevision = 0

function chainChanged(chainId: unknown) {
  chainRevision++
  walletState.chainId = typeof chainId === 'string' && /^0x[\da-f]+$/i.test(chainId) ? BigInt(chainId).toString() : ''
}

function accountsChanged(accounts: unknown) {
  accountRevision++
  walletState.account = firstAccount(accounts)
}
function disconnected() {
  accountsChanged([])
  chainChanged('')
}

function bind(provider: WalletProvider) {
  if (wallet) return
  wallet = provider
  walletState.checking = true
  provider.on('accountsChanged', accountsChanged)
  provider.on('chainChanged', chainChanged)
  provider.on('disconnect', disconnected)
  // Restore an existing permission without opening a MetaMask prompt.
  const initialAccount = accountRevision
  void provider.request({ method: 'eth_accounts' })
    .then(accounts => {
      if (wallet === provider && initialAccount === accountRevision) accountsChanged(accounts)
    }).catch(() => {}).finally(() => {
      if (wallet === provider) walletState.checking = false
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
  if (!wallet) walletState.checking = false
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
  walletState.action = 'connect'
  try {
    const revision = accountRevision
    const accounts = await provider.request({ method: 'eth_requestAccounts' })
    if (wallet !== provider) return
    if (revision === accountRevision) accountsChanged(accounts)
    await syncWalletChain(provider)
  } catch (reason) {
    showError('Could not connect MetaMask', reason)
  } finally {
    walletState.action = null
  }
}

const shardOptions = shards.map(({ chainId, name }) => ({ value: chainId, label: name }))
const form = reactive({ source: null as string | null, destination: null as string | null, amount: '' })
const source = computed({
  get() {
    if (form.source) return form.source
    const { account, chainId } = walletState
    const connected = account ? shards.find(shard => shard.chainId === chainId) : undefined
    return (connected ?? shards[0])?.chainId
  },
  set: (chain: string | null) => { form.source = chain },
})
const destinations = computed(() => shardOptions.map(option => ({ ...option, disabled: option.value === source.value })))
watch(source, chain => {
  if (form.destination === chain) form.destination = null
}, { flush: 'sync' })

type ReadQuote<T> = (signal: AbortSignal) => Promise<T>

// undefined while loading, null when unavailable. Changing the request cancels old reads.
function useAmountQuery<T>(request: () => ReadQuote<T> | undefined, initialDelay = 0) {
  const value = shallowRef<T | null>()
  let refresh = () => {}
  watch(request, (read, _previous, onCleanup) => {
    value.value = read ? undefined : null
    if (!read) return
    let controller: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      clearTimeout(timer)
      controller?.abort()
      const current = new AbortController()
      controller = current
      const result = await read(current.signal).catch(() => null)
      if (current.signal.aborted) return
      value.value = result
      timer = setTimeout(load, 15_000)
    }
    refresh = load
    onCleanup(() => {
      controller?.abort()
      clearTimeout(timer)
      refresh = () => {}
    })
    if (initialDelay) timer = setTimeout(load, initialDelay)
    else void load()
  }, { immediate: true, flush: 'sync' })
  return { value, refresh: () => refresh() }
}

const { value: balance, refresh: refreshBalance } = useAmountQuery(() => {
  const chain = source.value
  const address = walletState.account
  if (chain && address && transferAvailable) return signal => shardBalance(chain, address, signal)
})
const { value: gasPrice } = useAmountQuery(() => {
  const chain = source.value
  if (chain && transferAvailable) return signal => shardGasPrice(chain, signal)
})
const balanceLabel = computed(() => {
  const amount = balance.value
  if (!walletState.account || amount === 0n) return '0 QKC'
  if (amount === undefined) return 'Loading…'
  return amount === null ? 'Unavailable' : qkcAmount(amount, 'short')
})
const fee = computed(() => {
  const price = gasPrice.value
  return price == null ? price : destinationFeeAtGasPrice(price)
})

const units = computed(() => qkcUnits(form.amount))
const route = computed(() => {
  const shard = shards.find(shard => shard.chainId === source.value)
  if (shard && form.destination) {
    return { source: shard.chainId, explorerUrl: shard.explorerUrl, destination: form.destination }
  }
})
const draft = computed(() => route.value && units.value ? { ...route.value, amount: units.value } : undefined)
const estimateSourceFee = computed(() => {
  const transfer = route.value
  const account = walletState.account
  const quote = fee.value
  if (!transfer || !account || !quote || !xShardOutboxAddress) return
  return async (amount: bigint, signal: AbortSignal) => {
    const tx = transferTransaction(transfer.source, transfer.destination, account, amount, xShardOutboxAddress, quote)
    const gas = await shardQuantity(transfer.source, 'eth_estimateGas', [tx], signal)
    return gas * quote.gasPrice
  }
})
const { value: maxQuote } = useAmountQuery(() => {
  const estimate = estimateSourceFee.value
  if (!estimate || balance.value == null || !fee.value) return
  const available = balance.value - fee.value.fee
  if (available <= 0n) return
  return async signal => {
    // The amount changes calldata and can change its gas cost. Verify the amount we fill.
    let amount = 1n
    let best = { amount: 0n, sourceFee: 0n }
    let upper = available
    while (best.amount < upper) {
      let next: bigint
      try {
        const sourceFee = await estimate(amount, signal)
        signal.throwIfAborted()
        next = available - sourceFee
        if (amount <= next) best = { amount, sourceFee }
        else upper = amount - 1n
        if (amount === next) break
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof Error) || !/insufficient funds|exceeds allowance/i.test(error.message)) throw error
        // A node may reject the estimate itself when the sender has too little left for gas.
        upper = amount - 1n
        next = upper - (available - upper)
      }
      amount = next > best.amount && next <= upper ? next : (best.amount + upper + 1n) / 2n
    }
    return best
  }
})
const matchesMax = computed(() => !!maxQuote.value?.amount && units.value === maxQuote.value.amount)
const { value: manualSourceFee } = useAmountQuery(() => {
  const estimate = estimateSourceFee.value
  const amount = units.value
  if (!matchesMax.value && estimate && amount && balance.value != null && fee.value && amount + fee.value.fee <= balance.value) {
    return signal => estimate(amount, signal)
  }
}, 250)
const sourceFee = computed(() => matchesMax.value ? maxQuote.value?.sourceFee : manualSourceFee.value)
const exceedsBalance = computed(() => units.value !== null && balance.value != null &&
  units.value + (fee.value?.fee ?? 0n) + (sourceFee.value ?? 0n) > balance.value)
const canSend = computed(() => !!draft.value && balance.value != null && sourceFee.value != null && !exceedsBalance.value)
const busy = computed(() => walletState.action !== null)

function fillMax() {
  if (maxQuote.value?.amount && !busy.value) form.amount = formatUnits(maxQuote.value.amount, 18)
}
const actionLabels = { connect: 'Connecting…', switch: 'Switching network…', send: 'Sending…' }
const buttonLabel = computed(() => walletState.action
  ? actionLabels[walletState.action] : walletState.account ? 'Send' : 'Connect MetaMask')

const feeInfoOpen = ref(false)
const feeLabel = computed(() => fee.value ? qkcAmount(fee.value.fee, 'short')
  : fee.value === undefined ? 'Estimating…' : 'Unavailable')

async function submit() {
  if (walletState.action) return
  if (!walletState.account) {
    await connectWallet()
    return
  }
  const transfer = draft.value
  const remember = history.value?.remember
  const provider = wallet
  if (!transfer || !provider || !xShardOutboxAddress || !canSend.value) return
  const { source, explorerUrl, destination, amount } = transfer
  const sender = walletState.account
  form.source = source
  walletState.action = 'send'
  try {
    await syncWalletChain(provider)
    if (wallet !== provider) return
    const current = draft.value
    if (current?.source !== source || current.destination !== destination || walletState.account.toLowerCase() !== sender.toLowerCase()) {
      throw new Error('The wallet account or selected shards changed. Review the transfer and try again.')
    }
    if (walletState.chainId !== source) {
      walletState.action = 'switch'
      await switchSource(provider, source)
      await syncWalletChain(provider)
      if (wallet !== provider) return
      walletState.action = 'send'
    }
    const hash = await sendTransfer(provider, source, destination, sender, amount, xShardOutboxAddress)
    notification.success({
      title: 'Transaction submitted',
      content: 'The transfer was submitted on shard ' + source + ' and is awaiting confirmation.',
      action: () => h('a', {
        href: explorerUrl + '/tx/' + hash, target: '_blank', rel: 'noopener noreferrer', title: hash,
      }, 'View transaction ' + shortHash(hash)),
      duration: 6500,
    })
    remember?.({
      source, destination, hash: hash.toLowerCase(), amount: amount.toString(),
      from: sender.toLowerCase(), to: sender.toLowerCase(), timestamp: Math.floor(Date.now() / 1000),
    })
    form.amount = ''
    refreshBalance()
  } catch (reason) {
    const title = walletState.action === 'switch' ? 'Could not switch to the source shard' : 'Could not submit the transaction'
    showError(title, reason, source)
  } finally {
    walletState.action = null
  }
}
</script>

<template>
  <div class="page-header transfer-header"><h1>Cross-shard transfer</h1></div>
  <section class="transfer-stage">
    <div v-if="transferAvailable" class="panel transfer-card">
      <div class="transfer-card-header">
        <TransferHistory ref="history" :account="walletState.account" :wallet-checking="walletState.checking" />
      </div>
      <form class="transfer" @submit.prevent="submit">
        <NConfigProvider class="chains" :theme-overrides="explorerTheme">
          <div class="field">
            <span id="transfer-from">From</span>
            <NSelect aria-labelledby="transfer-from" v-model:value="source" :options="shardOptions" placeholder="Select shard"
              :disabled="busy" to=".app-shell" />
          </div>
          <span class="chain-direction" aria-hidden="true"><Icon name="arrow" /></span>
          <div class="field">
            <span id="transfer-to">To</span>
            <NSelect v-model:value="form.destination" aria-labelledby="transfer-to" placeholder="Select shard"
              :options="destinations" :disabled="busy" to=".app-shell" />
          </div>
        </NConfigProvider>
        <div class="field amount-section">
          <div class="amount-heading">
            <label for="transfer-amount">Amount</label>
            <span class="balance" role="status">Balance: <strong>{{ balanceLabel }}</strong></span>
          </div>
          <span class="amount-field" :class="{ 'invalid-amount': (form.amount && !units) || exceedsBalance }">
            <input id="transfer-amount" v-model="form.amount" aria-label="Amount in QKC" inputmode="decimal" placeholder="0.00" autocomplete="off" :disabled="busy">
            <strong>QKC</strong>
          </span>
          <button class="max-amount" type="button" :disabled="busy || !maxQuote?.amount" @click="fillMax">Max</button>
          <small v-if="form.amount && !units" class="amount-error" role="status">Enter a positive amount with up to 18 decimal places.</small>
          <small v-else-if="exceedsBalance" class="amount-error" role="status">{{ insufficientTransferBalance }}</small>
          <small v-else-if="draft && walletState.account && fee && balance != null && sourceFee === null" class="amount-error" role="status">
            Source gas estimation failed. Check your balance or try a smaller amount.
          </small>
        </div>
        <dl class="transfer-summary">
          <div v-if="walletState.account">
            <dt>Recipient</dt><dd class="mono" :title="walletState.account">{{ shortHash(walletState.account) }}</dd>
          </div>
          <div v-if="draft && walletState.account">
            <dt>Estimated source gas fee</dt>
            <dd>{{ sourceFee != null ? qkcAmount(sourceFee, 'short') : sourceFee === undefined ? 'Estimating…' : 'Unavailable' }}</dd>
          </div>
          <div>
            <dt class="fee-label">
              Estimated destination fee
              <NPopover v-model:show="feeInfoOpen" trigger="hover" placement="top-start" to=".app-shell"
                :theme-overrides="explorerTheme.Popover">
                <template #trigger>
                  <button class="fee-info-button" type="button" aria-label="How the destination fee is estimated"
                    :aria-expanded="feeInfoOpen" :aria-describedby="feeInfoOpen ? 'destination-fee-info' : undefined"
                    @focus="feeInfoOpen = true" @blur="feeInfoOpen = false" @click="feeInfoOpen = true"
                    @keydown.esc="feeInfoOpen = false"><Icon name="info" /></button>
                </template>
                <div id="destination-fee-info" class="fee-info">
                  <p>The destination shard uses gas to credit the transfer. The sender prepays this fee on the source shard.</p>
                  <p v-if="fee" class="fee-formula">
                    {{ integer(fee.gas) }} gas × {{ integer(fee.gasPrice) }} wei per gas (source gas price)
                    ≈ {{ feeLabel }}
                  </p>
                  <p v-else>The estimate will update when the source shard’s gas price is available.</p>
                  <p>MetaMask’s gas price is checked again before you sign.</p>
                </div>
              </NPopover>
            </dt>
            <dd :class="{ 'fee-pending': !fee }">{{ feeLabel }}</dd>
          </div>
        </dl>
        <button class="button send" :aria-busy="busy" :disabled="busy || (!!walletState.account && !canSend) || !source">
          {{ buttonLabel }}
        </button>
      </form>
    </div>
    <p v-else class="panel request-state">Cross-shard transfers are unavailable on this network.</p>
  </section>
</template>

<style scoped>
.transfer-header { margin-bottom: clamp(48px, 8.8cqi, 86px); }
.transfer-header h1 { margin: 0; text-wrap: balance; }
.transfer-stage { display: grid; justify-items: center; }
.transfer-card { width: min(100%, 540px); padding: clamp(18px, 4cqi, 30px); }
.transfer-card-header { display: flex; justify-content: flex-end; margin-bottom: 14px; }
.transfer { display: grid; gap: 22px; }
.field { display: grid; min-width: 0; gap: 8px; color: var(--text); font-size: 13px; line-height: 18px; font-weight: 600; }
.chains { display: grid; grid-template-columns: minmax(0, 1fr) 28px minmax(0, 1fr); align-items: end; gap: 6px; }
#transfer-from { text-align: start; }
#transfer-to { text-align: end; }
.chain-direction { display: grid; height: 48px; place-items: center; color: var(--accent); }
.chain-direction .icon { width: 17px; height: 17px; }
.amount-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.balance { display: inline-flex; justify-content: flex-end; align-items: baseline; flex-wrap: wrap; gap: 5px; min-width: 0; color: var(--muted); text-align: end; font-size: 12px; font-weight: 400; }
.balance strong { color: var(--text); font-weight: 500; overflow-wrap: anywhere; }
.amount-field { display: flex; align-items: center; gap: 12px; min-height: 78px; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--card-radius); background: var(--tint); }
.amount-field strong { display: inline-flex; padding: 4px 9px; border: 1px solid var(--line); border-radius: var(--pill-radius); background: var(--surface); color: var(--accent); font-size: 12px; }
.max-amount { justify-self: end; min-height: 24px; padding: 2px 8px; border: 0; border-radius: var(--pill-radius); background: var(--selected); color: var(--accent); font: inherit; font-size: 12px; }
.max-amount:disabled { cursor: not-allowed; opacity: .55; }
input { width: 0; flex: 1; padding: 0; border: 0; outline: none; color: var(--text); background: transparent; font: inherit; font-size: clamp(25px, 6cqi, 34px); line-height: 1.2; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
input::placeholder { color: var(--muted); opacity: .75; }
.amount-field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--selected); }
.amount-field.invalid-amount { border-color: color-mix(in srgb, var(--text) 35%, #d35460); }
.amount-error { color: color-mix(in srgb, var(--text) 40%, #d35460); font-size: 12px; font-weight: 500; }
.field :deep(.n-select:has(:focus-visible)) { border-radius: var(--card-radius); outline: 3px solid var(--focus-ring); outline-offset: 3px; }
.send { display: inline-flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 48px; border-color: var(--accent); border-radius: 12px; background: var(--accent); color: var(--surface); font-size: 14px; font-weight: 600; }
.send:hover:not(:disabled) { filter: brightness(1.08); }
.send:disabled { opacity: 1; cursor: not-allowed; background: var(--selected); border-color: var(--line); color: var(--muted); }
.send[aria-busy="true"]::after {
  content: '';
  width: 1em;
  height: 1em;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
}
@media (prefers-reduced-motion: no-preference) {
  .send[aria-busy="true"]::after { animation: send-spin .8s linear infinite; }
}
@keyframes send-spin { to { transform: rotate(360deg); } }
@container (max-width: 450px) {
  .transfer { gap: 18px; }
  .chains { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .chain-direction { display: none; }
}
.transfer-summary { margin: 0; padding-top: 12px; border-top: 1px solid var(--hairline); display: grid; gap: 6px; }
.transfer-summary div { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 3px 12px; }
.transfer-summary dt { color: var(--muted); font-size: 12px; }
.transfer-summary dd { margin: 0; color: var(--text); font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.transfer-summary .fee-pending { color: var(--muted); }
.fee-label { display: inline-flex; align-items: center; gap: 3px; }
.fee-info-button { display: inline-grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; color: var(--accent); background: transparent; cursor: help; }
.fee-info-button:hover { background: var(--tint); }
.fee-info-button .icon { width: 15px; height: 15px; }
.fee-info { max-width: min(300px, calc(100vw - 64px)); font-size: 13px; line-height: 20px; }
.fee-info p { margin: 0; overflow-wrap: anywhere; }
.fee-info p + p { margin-top: 8px; }
.fee-formula { color: var(--accent); font-variant-numeric: tabular-nums; }
</style>
