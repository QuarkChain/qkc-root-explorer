<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { NConfigProvider, NSelect } from 'naive-ui'
import { explorerTheme } from '../theme.ts'
import { getConfig } from '../config.ts'
import { qkcUnits } from '../lib/transfer.ts'
import type { Transfer } from '../lib/xshard.ts'
import type { TransferWallet } from '../composables/transfer-wallet.ts'
import { useTransferAmounts } from '../composables/transfer-amounts.ts'
import TransferSummary from './TransferSummary.vue'
import Icon from './Icon.vue'

const props = defineProps<{ wallet: TransferWallet; outbox: string; onSubmitted: (transfer: Transfer) => void }>()
const { shards } = getConfig()
const shardOptions = shards.map(({ chainId, name }) => ({ value: chainId, label: name }))
const form = reactive({ source: null as string | null, destination: null as string | null, amount: '' })
const source = computed({
  get() {
    if (form.source) return form.source
    const { account, chainId } = props.wallet.state
    const connected = account ? shards.find(shard => shard.chainId === chainId) : undefined
    return (connected ?? shards[0])?.chainId
  },
  set: (chain: string | null) => { form.source = chain },
})
const destinations = computed(() => shardOptions.map(option => ({ ...option, disabled: option.value === source.value })))
watch(source, chain => {
  if (form.destination === chain) form.destination = null
}, { flush: 'sync' })

const { balance, balanceLabel, fee, refreshBalance } = useTransferAmounts(() => props.wallet.state.account, source)
const units = computed(() => qkcUnits(form.amount))
const exceedsBalance = computed(() => units.value !== null && balance.value != null && units.value > balance.value)
const draft = computed(() => {
  if (source.value && form.destination && units.value && !exceedsBalance.value) {
    return { source: source.value, destination: form.destination, amount: units.value }
  }
})
const busy = computed(() => props.wallet.state.action !== null)
const actionLabels = { connect: 'Connecting…', switch: 'Switching network…', send: 'Sending…' }
const buttonLabel = computed(() => props.wallet.state.action
  ? actionLabels[props.wallet.state.action] : props.wallet.state.account ? 'Send' : 'Connect MetaMask')

async function submit() {
  const transfer = await props.wallet.submit(() => draft.value, props.outbox)
  if (transfer) {
    props.onSubmitted(transfer)
    form.amount = ''
    refreshBalance()
  }
}
</script>

<template>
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
      <small v-if="form.amount && !units" class="amount-error" role="status">Enter a positive amount with up to 18 decimal places.</small>
      <small v-else-if="exceedsBalance" class="amount-error" role="status">Amount exceeds your balance.</small>
    </div>
    <TransferSummary :account="wallet.state.account" :fee="fee" />
    <button class="button send" :aria-busy="busy" :disabled="busy || (!!wallet.state.account && !draft) || !source">
      {{ buttonLabel }}
    </button>
  </form>
</template>

<style scoped>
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
input { width: 0; flex: 1; padding: 0; border: 0; outline: none; color: var(--text); background: transparent; font: inherit; font-size: clamp(25px, 6cqi, 34px); line-height: 1.2; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
input::placeholder { color: var(--muted); opacity: .75; }
.amount-field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--selected); }
.amount-field.invalid-amount { border-color: color-mix(in srgb, var(--text) 35%, #d35460); }
.amount-error { color: color-mix(in srgb, var(--text) 40%, #d35460); font-size: 12px; font-weight: 500; }
.field :deep(.n-select:has(:focus-visible)) { border-radius: var(--card-radius); outline: 3px solid var(--focus-ring); outline-offset: 3px; }
.send { width: 100%; min-height: 48px; border-color: var(--accent); border-radius: 12px; background: var(--accent); color: var(--surface); font-size: 14px; font-weight: 600; }
.send:hover:not(:disabled) { filter: brightness(1.08); }
.send:disabled { opacity: 1; cursor: not-allowed; background: var(--selected); border-color: var(--line); color: var(--muted); }
@container (max-width: 450px) {
  .transfer { gap: 18px; }
  .chains { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .chain-direction { display: none; }
}
</style>
