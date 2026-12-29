<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { transferStatus } from '../composables/transfer-history.ts'
import type { TransferRow } from '../lib/transfer-history-cache.ts'
import { age, qkcAmount, timestamp } from '../lib/format.ts'
import Icon from './Icon.vue'

const props = defineProps<{
  account: string
  rows: TransferRow[]
  walletChecking: boolean
  loading: boolean
  historyError: boolean
  shards: { chainId: string; name: string; explorerUrl: string }[]
}>()
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const backButton = useTemplateRef<HTMLButtonElement>('backButton')
const closeButton = useTemplateRef<HTMLButtonElement>('closeButton')
const historyOpened = ref(false)
const selectedId = ref('')
const selected = computed(() => props.rows.find(row => row.id === selectedId.value))
const initialLoading = computed(() => props.walletChecking || props.loading)
const findShard = (chain: string) => props.shards.find(shard => shard.chainId === chain)
const shardName = (chain: string) => findShard(chain)?.name ?? 'Shard ' + chain
const txUrl = (chain: string, hash: string) => {
  const shard = findShard(chain)
  return shard ? shard.explorerUrl + '/tx/' + hash : undefined
}
const failed = (row: TransferRow) => row.sourceFailed || row.destination?.successful === false
const tone = (row: TransferRow) => failed(row) ? 'failed' : row.destination?.successful ? 'done' : 'waiting'
const statusIcon = (row: TransferRow) => failed(row) ? 'close'
  : row.destination?.successful ? 'check' : row.updateError ? 'info' : 'clock'

function openHistory() {
  if (dialog.value && !dialog.value.open) {
    dialog.value.showModal()
    historyOpened.value = true
  }
}

async function openDetails(id: string) {
  selectedId.value = id
  await nextTick()
  backButton.value?.focus()
}

async function backToHistory() {
  const id = selectedId.value
  selectedId.value = ''
  await nextTick()
  const rows = dialog.value?.querySelectorAll<HTMLButtonElement>('.transfer-row')
  const row = rows && Array.from(rows).find(button => button.dataset.transferId === id)
  const focusTarget = row ?? closeButton.value
  focusTarget?.focus()
}

function resetSelection() {
  if (!dialog.value?.open) selectedId.value = ''
}

function cancel(event: Event) {
  if (!selected.value) return
  event.preventDefault()
  void backToHistory()
}

watch(() => props.account.toLowerCase(), () => {
  if (selectedId.value) void backToHistory()
})
watch(selected, row => {
  if (!row && selectedId.value) void backToHistory()
})

const stepStatus = {
  done: 'Completed',
  current: 'Waiting for confirmation',
  pending: 'Waiting for the previous step',
  failed: 'Failed',
}

interface TransferStep {
  title: string
  state: keyof typeof stepStatus
  chain?: string
  internal?: string
  external?: string
  link: string
  detail?: string
}

const steps = computed<TransferStep[]>(() => {
  const row = selected.value
  if (!row) return []
  const { transfer, message, root, destination } = row
  const source = txUrl(transfer.source, transfer.hash)
  const target = message && destination ? txUrl(transfer.destination, message.depositHash) : undefined
  return [
    {
      title: 'Source shard', chain: shardName(transfer.source),
      state: row.sourceFailed ? 'failed' : message ? 'done' : 'current',
      external: source, link: 'View source transaction',
      detail: row.sourceFailed ? 'The source transaction did not start the transfer.' : undefined,
    },
    {
      title: 'Root chain',
      state: root ? 'done' : message ? 'current' : 'pending',
      internal: root ? '/block/' + root.hash : undefined,
      link: 'View root block',
      detail: row.checking ? 'Verifying root confirmation…' : undefined,
    },
    {
      title: 'Destination shard', chain: shardName(transfer.destination),
      state: destination ? destination.successful ? 'done' : 'failed' : root ? 'current' : 'pending',
      external: target, link: 'View destination transaction',
      detail: destination?.successful === false ? 'The destination deposit failed.' : undefined,
    },
  ]
})
</script>

<template>
  <button class="button history-trigger" type="button" aria-label="History" title="History"
    aria-haspopup="dialog" aria-controls="transfer-history-dialog" :data-nudge="!historyOpened" @click="openHistory">
    <Icon name="history" />
  </button>

  <dialog id="transfer-history-dialog" ref="dialog" class="panel transfer-sheet" aria-labelledby="transfer-sheet-heading"
    @cancel="cancel" @close="resetSelection">
    <header class="sheet-header">
      <button v-if="selected" ref="backButton" class="sheet-icon-button" type="button" aria-label="Back to history" @click="backToHistory">
        <Icon name="left" />
      </button>
      <div class="sheet-heading">
        <h2 id="transfer-sheet-heading">{{ selected ? 'Transfer progress' : 'History' }}</h2>
        <p v-if="!selected">Last 3 days</p>
      </div>
      <form method="dialog">
        <button ref="closeButton" class="sheet-icon-button" type="submit" aria-label="Close transfer history" autofocus><Icon name="close" /></button>
      </form>
    </header>

    <div v-if="selected" class="sheet-body progress-body">
      <div class="progress-summary">
        <strong>{{ qkcAmount(selected.transfer.amount) }}</strong>
        <p>{{ shardName(selected.transfer.source) }} → {{ shardName(selected.transfer.destination) }}</p>
      </div>
      <span class="sr-only" aria-live="polite">{{ transferStatus(selected) }}</span>
      <ol class="transfer-steps">
        <li v-for="step in steps" :key="step.title" :data-state="step.state" :aria-current="step.state === 'current' ? 'step' : undefined">
          <span class="step-mark" aria-hidden="true">
            <Icon v-if="step.state === 'done'" name="check" />
            <Icon v-else-if="step.state === 'failed'" name="close" />
            <Icon v-else-if="step.state === 'current'" name="clock" />
          </span>
          <div class="step-details">
            <div class="step-title">
              <strong>{{ step.title }}</strong>
              <span v-if="step.chain" class="step-chain">{{ step.chain }}</span>
              <span class="sr-only">{{ stepStatus[step.state] }}</span>
            </div>
            <p v-if="step.detail">{{ step.detail }}</p>
            <RouterLink v-if="step.internal" :to="step.internal">{{ step.link }}</RouterLink>
            <a v-else-if="step.external" :href="step.external" target="_blank" rel="noopener noreferrer">{{ step.link }} <Icon name="external" /></a>
          </div>
        </li>
      </ol>
      <p v-if="selected.updateError" class="history-notice" role="status">Status update unavailable. Retrying automatically.</p>
    </div>

    <div v-else class="sheet-body history-body">
      <div v-if="initialLoading && !rows.length" class="history-loading" role="status">
        <span class="loading-spinner" aria-hidden="true"></span>
        <span>{{ walletChecking ? 'Checking wallet connection…' : 'Loading transfers and checking confirmations…' }}</span>
      </div>
      <div v-else-if="!initialLoading && (!account || !rows.length)"
        class="history-empty" role="status">
        <span class="empty-icon" aria-hidden="true"><Icon :name="historyError ? 'info' : 'history'" /></span>
        <strong>{{ !account ? 'Wallet not connected' : historyError ? 'History temporarily unavailable' : 'No recent transfers' }}</strong>
        <p>{{ !account ? 'Connect MetaMask on the transfer page to view your history.'
          : historyError ? 'We’ll retry the shard checks automatically.' : 'Cross-shard transfers from the last 3 days will appear here.' }}</p>
      </div>
      <p v-if="historyError && rows.length && !initialLoading" class="history-notice" role="status">
        Some shards could not be checked. Retrying automatically.
      </p>
      <ul v-if="rows.length" class="transfer-list">
        <li v-for="row in rows" :key="row.id">
          <button type="button" class="transfer-row" :data-transfer-id="row.id" @click="openDetails(row.id)">
            <span class="row-route">
              <strong><span>{{ row.transfer.source }}</span><Icon name="arrow" /><span>{{ row.transfer.destination }}</span></strong>
              <span class="row-age" :title="timestamp(String(row.transfer.timestamp))">{{ age(String(row.transfer.timestamp)) }}</span>
            </span>
            <span class="row-amount">
              <strong>{{ qkcAmount(row.transfer.amount).replace(/ QKC$/, '') }}</strong>
              <span class="row-unit">QKC</span>
            </span>
            <span class="row-icon" :data-tone="tone(row)" :title="transferStatus(row)">
              <Icon :name="statusIcon(row)" />
              <span class="sr-only">{{ transferStatus(row) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>
  </dialog>
</template>

<style scoped>
.history-trigger {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 9px;
  color: var(--accent);
}
.history-trigger .icon { width: 16px; height: 16px; }
.history-trigger:hover, .sheet-icon-button:hover { background: var(--tint); }
@media (prefers-reduced-motion: no-preference) {
  .history-trigger[data-nudge="true"]:not(:hover, :focus-visible) .icon {
    transform-origin: center;
    animation: history-nudge 7s ease-in-out 3s infinite;
  }
}
@keyframes history-nudge {
  0%, 9%, 100% { transform: none; }
  1.5% { transform: translateX(-2px) rotate(-14deg); }
  3% { transform: translateX(2px) rotate(12deg); }
  5% { transform: translateX(-1px) rotate(-8deg); }
  7% { transform: rotate(5deg); }
}
.transfer-sheet {
  --transfer-done: color-mix(in srgb, var(--text) 52%, #279568);
  --transfer-failed: color-mix(in srgb, var(--text) 52%, #e25353);
  --sheet-inset: clamp(16px, 4vw, 26px);
  width: min(570px, calc(100% - 24px));
  max-height: min(660px, calc(100dvh - 32px));
  padding: 0;
  border-radius: 18px;
  box-shadow: 0 18px 65px rgb(11 20 32 / 22%);
  color: var(--text);
}
.transfer-sheet[open] { display: flex; flex-direction: column; }
.transfer-sheet::backdrop { background: rgb(14 22 35 / 48%); }
.sheet-header { display: flex; align-items: center; gap: 9px; padding: 17px var(--sheet-inset); border-bottom: 1px solid var(--hairline); }
.sheet-heading { flex: 1; min-width: 0; }
.sheet-heading h2 { margin: 0; color: var(--text); font-size: 17px; line-height: 24px; letter-spacing: -.02em; }
.sheet-heading p { margin: 3px 0 0; color: var(--muted); font-size: 12px; }
.sheet-icon-button {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 10px;
  color: var(--accent);
  background: var(--surface);
}
.sheet-icon-button .icon { width: 17px; height: 17px; }
.sheet-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.history-body { padding: 6px var(--sheet-inset) 14px; }
.history-body:has(.history-loading) { padding-block: 0; }
.history-empty { display: grid; justify-items: center; gap: 6px; padding: 34px 10px 38px; text-align: center; }
.empty-icon, .row-icon { display: grid; place-items: center; background: var(--tint); color: var(--accent); }
.empty-icon { width: 44px; height: 44px; margin-bottom: 5px; border-radius: 13px; }
.history-empty strong { font-size: 14px; }
.history-empty p { max-width: 260px; margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
.history-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 210px;
  gap: 12px;
  padding: 20px 8px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.loading-spinner {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: history-spin .8s linear infinite;
}
@keyframes history-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .loading-spinner { animation: none; } }
.history-notice { margin: 9px 0 4px; padding: 9px 10px; border-radius: 8px; background: var(--tint); color: var(--muted); font-size: 12px; line-height: 1.5; }
.transfer-list, .transfer-steps { margin: 0; padding: 0; list-style: none; }
.transfer-list li + li { border-top: 1px solid var(--hairline); }
.transfer-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto) 30px;
  gap: 12px;
  align-items: center;
  width: 100%;
  min-height: 62px;
  padding: 9px 8px;
  border: 0;
  border-radius: 10px;
  color: var(--text);
  background: var(--surface);
  text-align: start;
}
.transfer-row:hover { background: var(--tint); }
.transfer-row:focus-visible { outline-offset: -3px; }
.row-icon { height: 30px; border-radius: 50%; }
.row-icon .icon { width: 15px; height: 15px; }
.row-route { display: grid; min-width: 0; gap: 4px; }
.row-route strong { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; }
.row-route .icon { width: 12px; height: 12px; color: var(--muted); }
.row-age, .row-unit { color: var(--muted); font-size: 11px; }
.row-amount { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: flex-end; gap: 2px 4px; min-width: 0; text-align: end; overflow-wrap: anywhere; }
.row-amount strong { min-width: 0; font-size: 14px; font-weight: 600; }
.row-icon[data-tone="done"] { color: var(--transfer-done); background: color-mix(in srgb, var(--transfer-done) 10%, var(--surface)); }
.row-icon[data-tone="failed"] { color: var(--transfer-failed); background: color-mix(in srgb, var(--transfer-failed) 10%, var(--surface)); }
.progress-body { padding: 16px var(--sheet-inset) 20px; }
.progress-summary { padding: 2px 3px 16px; border-bottom: 1px solid var(--hairline); }
.progress-summary strong { font-size: 24px; color: var(--text); letter-spacing: -.03em; overflow-wrap: anywhere; }
.progress-summary p { color: var(--muted); font-size: 12px; margin: 4px 0 0; }
.transfer-steps { padding: 16px 3px 0; }
.transfer-steps li { position: relative; display: grid; grid-template-columns: 29px minmax(0, 1fr); gap: 12px; min-height: 51px; padding-bottom: 12px; }
.transfer-steps li:last-child { min-height: 0; padding-bottom: 0; }
.transfer-steps li:not(:last-child)::after { content: ''; position: absolute; top: 29px; bottom: 0; left: 14px; width: 1px; background: var(--line); }
.step-mark { display: grid; width: 29px; height: 29px; place-items: center; border: 1px solid var(--line); border-radius: 50%; color: var(--accent); }
.step-mark .icon { width: 15px; height: 15px; }
[data-state="current"] .step-mark { background: var(--selected); border-color: var(--accent); }
[data-state="done"] .step-mark { color: var(--transfer-done); background: color-mix(in srgb, var(--transfer-done) 10%, var(--surface)); }
[data-state="failed"] .step-mark { color: var(--transfer-failed); }
[data-state="pending"] .step-details { color: var(--muted); }
[data-state="pending"] .step-mark { border-color: var(--hairline); background: var(--tint); }
.step-details { padding-top: 3px; }
.step-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 7px; }
.step-title strong { font-size: 13px; }
.step-chain, .step-details p { color: var(--muted); font-size: 12px; }
.step-details p { margin: 3px 0; line-height: 1.5; }
.step-details a { display: inline-flex; align-items: center; gap: 4px; margin-top: 3px; font-size: 12px; }
.step-details a .icon { width: 12px; height: 12px; }
@media (max-width: 410px) {
  .transfer-row { grid-template-columns: minmax(0, 1fr) minmax(0, auto) 28px; gap: 8px; padding-inline: 4px; }
  .row-icon { height: 28px; }
  .sheet-header { padding-block: 14px; }
  .row-route strong { gap: 3px; font-size: 12px; }
}
</style>
