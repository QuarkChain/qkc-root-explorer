<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { NConfigProvider, NPopover, NSelect, useNotification } from 'naive-ui'
import { explorerTheme } from '../theme.ts'
import { getConfig } from '../config.ts'
import { shardBalance } from '../lib/overview.ts'
import { integer, qkcAmount, shortHash } from '../lib/format.ts'
import { estimateDestinationFee, firstAccount, qkcUnits, sendTransfer, switchSource, type WalletProvider } from '../lib/transfer.ts'

const { shards, xShardOutboxAddress } = getConfig()
const notification = useNotification()
const account = ref('')
const walletChainId = ref('')
const chosenSource = ref<string | null>(null)
const source = computed(() => {
  if (chosenSource.value) return shards.find(shard => shard.chainId === chosenSource.value)
  return (account.value && shards.find(shard => shard.chainId === walletChainId.value)) || shards[0]
})
const selectedSource = computed(() => source.value?.chainId)
const connected = computed(() => !!account.value && selectedSource.value === walletChainId.value)
const shardOptions = shards.map(({ chainId, name }) => ({ value: chainId, label: name }))
const destinations = computed(() => shardOptions.map(option => ({ ...option, disabled: option.value === selectedSource.value })))
const destination = ref<string | null>(null)
const amount = ref('')
const units = computed(() => qkcUnits(amount.value))
const destinationFee = ref<Awaited<ReturnType<typeof estimateDestinationFee>> | null>(null)
const feeInfoOpen = ref(false)
const balance = ref<bigint | null>(null)
const balanceLabel = computed(() => balance.value === null
  ? (account.value ? '—' : qkcAmount(0n, 'short'))
  : qkcAmount(balance.value, 'short'))
const destinationFeeLabel = computed(() => destinationFee.value === null ? '—' : qkcAmount(destinationFee.value.fee, 'short'))
const balanceRefresh = ref(0)
const exceedsBalance = computed(() => units.value !== null && balance.value !== null && units.value > balance.value)
const canSend = computed(() => source.value && destination.value && units.value && !exceedsBalance.value)
const busy = ref(false)
const incomplete = computed(() => !source.value || (connected.value && !canSend.value))
const submitted = ref<{ hash: string; url: string }>()
let wallet: WalletProvider | undefined
let accountRevision = 0
let chainRevision = 0

watch([account, selectedSource, balanceRefresh], async ([address, chain], _previous, onCleanup) => {
  balance.value = null
  if (!address || !chain) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const current = await shardBalance(chain, address, controller.signal).catch(() => null)
  if (!controller.signal.aborted) balance.value = current
}, { flush: 'sync' })

watch([connected, selectedSource, balanceRefresh], async ([ready], _previous, onCleanup) => {
  destinationFee.value = null
  const provider = wallet
  if (!ready || !provider || !xShardOutboxAddress) return

  let current = true
  onCleanup(() => { current = false })
  const fee = await estimateDestinationFee(provider).catch(() => null)
  if (current) destinationFee.value = fee
})

watch(source, shard => {
  if (shard?.chainId === destination.value) destination.value = null
}, { flush: 'sync' })

function chainChanged(chainId: unknown) {
  chainRevision++
  walletChainId.value = typeof chainId === 'string' && /^0x[\da-f]+$/i.test(chainId) ? BigInt(chainId).toString() : ''
}

function accountsChanged(accounts: unknown) {
  accountRevision++
  account.value = firstAccount(accounts)
}
function disconnected() {
  accountsChanged([])
  chainChanged('')
}

function bind(provider: WalletProvider) {
  if (wallet) return
  wallet = provider
  provider.on('accountsChanged', accountsChanged)
  provider.on('chainChanged', chainChanged)
  provider.on('disconnect', disconnected)
  // Restore an existing permission without opening a MetaMask prompt.
  const initialAccount = accountRevision
  const initialChain = chainRevision
  void Promise.all([provider.request({ method: 'eth_accounts' }), provider.request({ method: 'eth_chainId' })])
    .then(([accounts, chain]) => {
      if (wallet !== provider) return
      if (initialAccount === accountRevision) accountsChanged(accounts)
      if (initialChain === chainRevision) chainChanged(chain)
    }).catch(() => {})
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
})
onUnmounted(() => {
  window.removeEventListener('eip6963:announceProvider', announce)
  wallet?.removeListener('accountsChanged', accountsChanged)
  wallet?.removeListener('chainChanged', chainChanged)
  wallet?.removeListener('disconnect', disconnected)
  wallet = undefined
})

function showError(title: string, reason: unknown) {
  const issue = reason as { code?: number; message?: string } | null
  if (issue?.code === 4001) {
    notification.info({ title: 'Request canceled', content: 'The request was canceled in MetaMask.', duration: 4500 })
    return
  }
  notification.error({ title, content: issue?.message || 'Check MetaMask and try again.', duration: 8000 })
}

async function matchNetwork() {
  if (!wallet) discover()
  if (!wallet) {
    notification.info({
      title: 'MetaMask is unavailable',
      content: 'Open this page in a browser with MetaMask enabled, then try connecting again.',
      duration: 8000,
    })
    return
  }
  busy.value = true
  chainRevision++
  try {
    if (!account.value) {
      accountsChanged(await wallet.request({ method: 'eth_requestAccounts' }))
    }
    chainChanged(await wallet.request({ method: 'eth_chainId' }))
    const id = selectedSource.value
    if (!id) return
    if (walletChainId.value !== id) {
      await switchSource(wallet, id)
      chainChanged(await wallet.request({ method: 'eth_chainId' }))
    }
    accountsChanged(await wallet.request({ method: 'eth_accounts' }))
    if (walletChainId.value !== id) {
      notification.info({
        title: 'Switch to shard ' + id,
        content: 'Select this network in MetaMask, then try again.',
        duration: 8000,
      })
    }
  } catch (reason) {
    const issue = reason as { code?: number; data?: { originalError?: { code?: number } } } | null
    if (issue?.code === 4902 || issue?.data?.originalError?.code === 4902) {
      notification.error({
        title: 'Shard ' + selectedSource.value + ' is not configured in MetaMask',
        content: 'Add the shard network in MetaMask using its RPC URL and chain ID, then try connecting again.',
        duration: 10000,
      })
    } else if (issue?.code === 4100) {
      notification.info({
        title: 'Wallet authorization required',
        content: 'Authorize this site in MetaMask, then try connecting again.',
        duration: 8000,
      })
    } else showError('Could not connect to the selected shard', reason)
  } finally {
    busy.value = false
  }
}

async function submit() {
  if (busy.value || !selectedSource.value) return
  if (!connected.value) return matchNetwork()
  const shard = source.value
  const target = destinations.value.find(entry => entry.value === destination.value && !entry.disabled)
  const value = units.value
  if (!canSend.value || !wallet || !shard || !target || !value || !xShardOutboxAddress) return
  busy.value = true
  submitted.value = undefined
  try {
    const hash = await sendTransfer(wallet, shard.chainId, target.value, account.value, value, xShardOutboxAddress)
    submitted.value = { hash, url: shard.explorerUrl + '/tx/' + hash }
    notification.success({
      title: 'Transaction submitted',
      content: 'The transfer was submitted on shard ' + shard.chainId + ' and is awaiting confirmation.',
      duration: 6500,
    })
    amount.value = ''
    balanceRefresh.value++
  } catch (reason) {
    showError('Could not submit the transaction', reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page-header"><h1>Cross-shard transfer</h1></div>
  <section class="transfer-stage">
    <form v-if="xShardOutboxAddress && shards.length > 1" class="panel transfer" @submit.prevent="submit">
      <div class="field">
        <div class="amount-heading">
          <label for="transfer-amount">Amount</label>
          <span class="balance" role="status">Balance: {{ balanceLabel }}</span>
        </div>
        <span class="amount-field">
          <input id="transfer-amount" v-model="amount" aria-label="Amount in QKC" inputmode="decimal" placeholder="0.00" autocomplete="off" :disabled="busy">
          <strong>QKC</strong>
        </span>
      </div>
      <small v-if="amount && !units" role="status">Enter a positive amount with up to 18 decimal places.</small>
      <small v-else-if="exceedsBalance" role="status">Amount exceeds your balance.</small>
      <NConfigProvider class="chains" :theme-overrides="explorerTheme">
        <div class="field">
          <span id="transfer-from">From chain</span>
          <NSelect aria-labelledby="transfer-from" :value="selectedSource" @update:value="chosenSource = $event" :options="shardOptions" placeholder="Select source shard"
            :disabled="busy" to=".app-shell" />
        </div>
        <div class="field">
          <span class="to-heading"><span id="transfer-to">To chain</span><span class="chain-direction" aria-hidden="true">↓</span></span>
          <NSelect v-model:value="destination" aria-labelledby="transfer-to" placeholder="Select destination shard"
            :options="destinations" :disabled="busy" to=".app-shell" />
        </div>
      </NConfigProvider>
      <p v-if="account" class="transfer-detail">
        <span>Recipient</span><span class="mono" :title="account">{{ shortHash(account) }}</span>
      </p>
      <div class="transfer-detail">
        <NPopover v-model:show="feeInfoOpen" trigger="hover" placement="top-start" to=".app-shell"
          :theme-overrides="explorerTheme.Popover">
          <template #trigger>
            <button class="fee-label" type="button" :aria-expanded="feeInfoOpen"
              :aria-describedby="feeInfoOpen ? 'destination-fee-info' : undefined"
              @focus="feeInfoOpen = true" @blur="feeInfoOpen = false" @click="feeInfoOpen = true"
              @keydown.esc="feeInfoOpen = false">
              Estimated destination fee
            </button>
          </template>
          <div id="destination-fee-info" class="fee-info">
            <p>The destination shard uses gas to credit the transfer. The sender prepays this fee on the source shard.</p>
            <p v-if="destinationFee" class="fee-formula">
              {{ integer(destinationFee.gas) }} gas × {{ integer(destinationFee.gasPrice) }} wei per gas (source gas price)
              ≈ {{ destinationFeeLabel }}
            </p>
            <p v-else>The estimate uses the destination gas requirement multiplied by the source shard’s gas price.</p>
          </div>
        </NPopover>
        <span>{{ destinationFeeLabel }}</span>
      </div>
      <button class="button send" :aria-busy="busy" :disabled="busy || incomplete">
        {{ connected ? 'Send' : 'Connect MetaMask' }}
      </button>
    </form>
    <p v-else class="panel request-state">Cross-shard transfers are unavailable on this network.</p>
    <div v-if="submitted" class="panel submitted-card transfer-detail" role="status">
      <span>Submitted on the source chain</span>
      <a class="mono" :href="submitted.url" :title="submitted.hash" target="_blank" rel="noopener noreferrer">{{ shortHash(submitted.hash) }}</a>
    </div>
  </section>
</template>

<style scoped>
.page-header { margin-bottom: 78px; }
.page-header h1 { margin: 0; }
.transfer-stage { display: grid; justify-items: center; gap: 16px; }
@media (max-width: 760px) { .page-header { margin-bottom: 54px; } }
.transfer, .submitted-card { width: min(100%, 600px); }
.transfer { padding: var(--card-inset); display: grid; gap: 24px; }
.submitted-card { padding: 12px var(--card-inset); }
.field { display: grid; gap: 8px; color: var(--text); font-size: 13px; line-height: 18px; font-weight: 500; }
.amount-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.balance { min-width: 0; text-align: right; overflow-wrap: anywhere; color: var(--muted); font-size: 12px; font-weight: 400; }
.amount-field { border: 1px solid var(--line); border-radius: var(--card-radius); color: var(--text); display: flex; align-items: center; gap: 12px; padding: 16px; background: var(--tint); }
.amount-field strong { color: var(--accent); font-size: 15px; }
input { width: 0; flex: 1; padding: 0; border: 0; outline: none; color: var(--text); background: transparent; font: inherit; font-size: 22px; line-height: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
.amount-field:focus-within { border-color: var(--accent); }
.field :deep(.n-select:has(:focus-visible)) { border-radius: var(--card-radius); outline: 3px solid var(--focus-ring); outline-offset: 3px; }
.transfer p { margin: 0; overflow-wrap: anywhere; }
.transfer-detail { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; color: var(--text); font-size: 14px; line-height: 20px; }
.transfer-detail > span:first-child { font-weight: 500; }
.transfer-detail > span:last-child { color: var(--accent); }
.transfer-detail .mono { font-size: 13px; }
.fee-label { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-weight: 500; cursor: help; }
.fee-info { max-width: min(300px, calc(100vw - 64px)); font-size: 13px; line-height: 20px; }
.fee-info p { margin: 0; overflow-wrap: anywhere; }
.fee-info p + p { margin-top: 8px; }
.fee-formula { color: var(--accent); font-variant-numeric: tabular-nums; }
.chains { display: grid; gap: 8px; }
.to-heading { position: relative; line-height: 24px; }
.chain-direction { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); color: var(--accent); font-size: 20px; line-height: 24px; }
.send { width: 100%; min-height: 52px; background: var(--accent); color: var(--surface); font-size: 16px; font-weight: 600; }
.send:disabled { opacity: 1; cursor: not-allowed; background: var(--selected); border-color: var(--line); color: var(--muted); }
</style>
