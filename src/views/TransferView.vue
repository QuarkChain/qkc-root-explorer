<script lang="ts">
import { fetchShardJson } from '../lib/shard-json.ts'
import { endpoints } from '../lib/endpoints.ts'
import { formatUnits, getAddress, isHexString, ZeroAddress } from 'ethers'
import { getConfig } from '../config.ts'
import { firstAccount, useTransferWallet, walletErrorCode, walletReconnectHint, type WalletProvider } from '../composables/transfer-wallet.ts'

export function qkcUnits(text: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{0,18}))?$/.exec(text.trim())
  if (!match || match[1].length > 78) return null
  const value = BigInt(match[1]) * 10n ** 18n + BigInt((match[2] ?? '').padEnd(18, '0'))
  return value > 0n && value < 2n ** 256n ? value : null
}

export function transferRecipient(text: string, account: string): string | null {
  try {
    const address = getAddress(text.trim() || account)
    return isHexString(address, 20) && address !== ZeroAddress ? address : null
  } catch {
    return null
  }
}

async function shardQuantity(chain: string, method: string, params: unknown[], signal: AbortSignal): Promise<bigint> {
  const { result, error } = await fetchShardJson(endpoints.shard(chain), signal, {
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

function transferTransaction(source: string, destination: string, account: string, recipient: string, amount: bigint,
  outbox: string, quote: ReturnType<typeof destinationFeeAtGasPrice>) {
  const value = amount + quote.fee
  if (value >= 2n ** 256n) throw new Error('Amount plus destination gas exceeds the transfer limit.')
  // send(uint256,address,uint256,uint64,bool,bytes), a value-only move with empty data.
  const args = [BigInt(destination), BigInt(recipient), amount, quote.gas, 1n, 192n, 0n]
  return { from: account, to: outbox, value: hex(value), gasPrice: hex(quote.gasPrice),
    data: '0xf7f7c1c9' + args.map(word).join(''), chainId: hex(BigInt(source)) }
}

export async function estimateDestinationFee(wallet: WalletProvider) {
  return destinationFeeAtGasPrice(quantity(await wallet.request({ method: 'eth_gasPrice' })))
}

export async function sendTransfer(wallet: WalletProvider, source: string, destination: string, account: string,
  amount: bigint, outbox: string, recipientInput = '') {
  if (source === destination || !firstAccount([account]) || amount <= 0n) throw new Error('Invalid transfer.')
  const recipient = transferRecipient(recipientInput, account)
  if (!recipient) throw new Error('Enter a valid, non-zero recipient address.')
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
  const tx = transferTransaction(source, destination, account, recipient, amount, outbox, quote)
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
import { computed, h, onMounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { NConfigProvider, NPopover, NSelect, useNotification } from 'naive-ui'
import { explorerTheme } from '../theme.ts'
import { integer, qkcAmount, shortHash } from '../lib/format.ts'
import Icon from '../components/Icon.vue'
import TransferHistory from '../components/TransferHistory.vue'

const { name, shards, xShardOutboxAddress } = getConfig()
const transferAvailable = !!xShardOutboxAddress && shards.length > 1
const history = useTemplateRef('history')
const transferWallet = useTransferWallet({ shards, name })
const { state: walletState, source, buttonAction, buttonLabel } = transferWallet
const notification = useNotification()

onMounted(() => {
  if (transferAvailable) void transferWallet.initialize().catch(reason => showError('Could Not Set Up the Source Network', reason))
})

function showError(title: string, reason: unknown) {
  const code = walletErrorCode(reason)
  if (code === 4001) return
  let content = (reason as Error | null)?.message || 'Check MetaMask and try again.'
  if (code === -32002) content = 'Check MetaMask for a pending request.'
  if (code === 4100) content = walletReconnectHint
  if (walletState.action === 'send' && code === -32603) {
    content += ' Missing network permissions? ' + walletReconnectHint
  }
  notification.error({ title: code === 4100 ? 'MetaMask Authorization Required' : title,
    content, duration: 8000 })
}

function selectSource(chain: string) {
  void transferWallet.selectSource(chain).catch(reason => showError('Could Not Switch to the Source Shard', reason))
}

const shardOptions = shards.map(({ chainId, name }) => ({ value: chainId, label: name }))
const form = reactive({ destination: null as string | null, recipient: '', amount: '' })
const recipient = computed(() => transferRecipient(form.recipient, walletState.account))
const invalidRecipient = computed(() => !!form.recipient.trim() && !recipient.value)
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
const draft = computed(() => route.value && units.value && recipient.value
  ? { ...route.value, amount: units.value, recipient: recipient.value } : undefined)
const estimateSourceFee = computed(() => {
  const transfer = route.value
  const account = walletState.account
  const to = recipient.value
  const quote = fee.value
  if (!transfer || !account || !to || !quote || !xShardOutboxAddress) return
  return async (amount: bigint, signal: AbortSignal) => {
    const tx = transferTransaction(transfer.source, transfer.destination, account, to, amount, xShardOutboxAddress, quote)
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
const canSend = computed(() => buttonAction.value === 'send' &&
  !!draft.value && balance.value != null && sourceFee.value != null && !exceedsBalance.value)
const busy = computed(() => walletState.action !== null)
const fieldsDisabled = computed(() => busy.value || walletState.checking || !walletState.account)

function fillMax() {
  if (maxQuote.value?.amount && !busy.value) form.amount = formatUnits(maxQuote.value.amount, 18)
}
const buttonDisabled = computed(() => busy.value || walletState.checking || !source.value || (buttonAction.value === 'send' && !canSend.value))

const feeInfoOpen = ref(false)
const feeLabel = computed(() => fee.value ? qkcAmount(fee.value.fee, 'short')
  : fee.value === undefined ? 'Estimating…' : 'Unavailable')

async function submit() {
  if (buttonDisabled.value) return
  if (buttonAction.value !== 'send') {
    try {
      await transferWallet.prepareSource()
    } catch (reason) {
      showError('Could Not Connect the Source Network', reason)
    }
    return
  }
  const transfer = draft.value
  const remember = history.value?.remember
  if (!transfer || !xShardOutboxAddress || !canSend.value) return
  const { source, explorerUrl, destination, amount, recipient } = transfer
  const sender = walletState.account
  walletState.action = 'send'
  try {
    const hash = await sendTransfer(transferWallet, source, destination, sender, amount, xShardOutboxAddress, recipient)
    notification.success({
      title: 'Transaction Submitted',
      content: 'The transfer was submitted on shard ' + source + ' and is awaiting confirmation.',
      action: () => h('a', {
        href: explorerUrl + '/tx/' + hash, target: '_blank', rel: 'noopener noreferrer', title: hash,
      }, 'View Transaction ' + shortHash(hash)),
      duration: 6500,
    })
    remember?.({
      source, destination, hash: hash.toLowerCase(), amount: amount.toString(),
      from: sender.toLowerCase(), to: recipient.toLowerCase(), timestamp: Math.floor(Date.now() / 1000),
    })
    form.amount = ''
    refreshBalance()
  } catch (reason) {
    showError('Could Not Submit the Transaction', reason)
    await transferWallet.refresh().catch(() => {})
  } finally {
    walletState.action = null
  }
}
</script>

<template>
  <div class="page-header transfer-header"><h1>Cross-Shard Transfer</h1></div>
  <section class="transfer-stage">
    <div v-if="transferAvailable" class="panel transfer-card">
      <div class="transfer-card-header">
        <TransferHistory ref="history" :account="walletState.account" :wallet-checking="walletState.checking" />
      </div>
      <form class="transfer" @submit.prevent="submit">
        <NConfigProvider class="chains" :theme-overrides="explorerTheme">
          <div class="field">
            <span id="transfer-from">From</span>
            <NSelect aria-labelledby="transfer-from" :value="source" @update:value="selectSource" :options="shardOptions"
              placeholder="Select Shard" :disabled="fieldsDisabled" to=".app-shell" />
          </div>
          <span class="chain-direction" aria-hidden="true"><Icon name="arrow" /></span>
          <div class="field">
            <span id="transfer-to">To</span>
            <NSelect v-model:value="form.destination" aria-labelledby="transfer-to" placeholder="Select Shard"
              :options="destinations" :disabled="fieldsDisabled" to=".app-shell" />
          </div>
        </NConfigProvider>
        <div class="field recipient-section">
          <label for="transfer-recipient">Recipient</label>
          <input id="transfer-recipient" v-model="form.recipient" class="recipient-input mono" type="text"
            :placeholder="walletState.account || 'Your Connected Wallet Address'" :title="recipient || undefined"
            autocomplete="off" autocapitalize="off" :spellcheck="false" :disabled="fieldsDisabled" :aria-invalid="invalidRecipient"
            :aria-describedby="invalidRecipient ? 'recipient-error' : undefined">
          <small v-if="invalidRecipient" id="recipient-error" class="amount-error" role="status">Enter a valid, non-zero recipient address.</small>
        </div>
        <div class="field amount-section">
          <div class="amount-heading">
            <label for="transfer-amount">Amount</label>
            <span class="balance" role="status">Balance: <strong>{{ balanceLabel }}</strong></span>
          </div>
          <span class="amount-field" :class="{ 'invalid-amount': (form.amount && !units) || exceedsBalance }">
            <input id="transfer-amount" v-model="form.amount" aria-label="Amount in QKC" inputmode="decimal" placeholder="0.00" autocomplete="off" :disabled="fieldsDisabled">
            <strong>QKC</strong>
          </span>
          <button class="max-amount" type="button" :disabled="fieldsDisabled || !maxQuote?.amount" @click="fillMax">Max</button>
          <small v-if="form.amount && !units" class="amount-error" role="status">Enter a positive amount with up to 18 decimal places.</small>
          <small v-else-if="exceedsBalance" class="amount-error" role="status">{{ insufficientTransferBalance }}</small>
          <small v-else-if="draft && walletState.account && fee && balance != null && sourceFee === null" class="amount-error" role="status">
            Source gas estimation failed. Check your balance or try a smaller amount.
          </small>
        </div>
        <dl class="transfer-summary">
          <div v-if="draft && walletState.account">
            <dt>Estimated Source Gas Fee</dt>
            <dd>{{ sourceFee != null ? qkcAmount(sourceFee, 'short') : sourceFee === undefined ? 'Estimating…' : 'Unavailable' }}</dd>
          </div>
          <div>
            <dt class="fee-label">
              Estimated Destination Fee
              <NPopover v-model:show="feeInfoOpen" trigger="hover" placement="top-start" to=".app-shell"
                :theme-overrides="explorerTheme.Popover">
                <template #trigger>
                  <button class="fee-info-button" type="button" aria-label="How the Destination Fee Is Estimated"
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
        <button class="button send" :aria-busy="busy" :disabled="buttonDisabled">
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
.recipient-input { width: 100%; min-width: 0; min-height: 48px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--card-radius); background: var(--tint); font-size: 13px; line-height: 20px; font-weight: 400; letter-spacing: normal; }
.recipient-input:focus { border-color: var(--accent); box-shadow: 0 0 0 2px var(--selected); }
.recipient-input[aria-invalid="true"] { border-color: color-mix(in srgb, var(--text) 35%, #d35460); }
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
