<script setup lang="ts">
import { computed, ref } from 'vue'
import { getConfig } from '../config.ts'
import { qkcAmount } from '../lib/format.ts'
import { shardAddressUrl, transferPerspective } from '../lib/transfer-display.ts'
import type { TransferRow } from './TransferHistory.vue'
import Icon from './Icon.vue'
import TransferDirection from './TransferDirection.vue'

const props = defineProps<{ row: TransferRow; status: string; account: string }>()
const { shards } = getConfig()
const perspective = computed(() => transferPerspective(props.row.transfer, props.account))
const parties = computed(() => [
  { label: 'From', chain: props.row.transfer.source, address: props.row.transfer.from, url: shardAddressUrl(shards, props.row.transfer.source, props.row.transfer.from) },
  { label: 'To', chain: props.row.transfer.destination, address: props.row.transfer.to, url: shardAddressUrl(shards, props.row.transfer.destination, props.row.transfer.to) },
])
const copyResult = ref<{ label: string; copied: boolean }>()
async function copyAddress(label: string, address: string) {
  try {
    await navigator.clipboard.writeText(address)
    copyResult.value = { label, copied: true }
  } catch {
    copyResult.value = { label, copied: false }
  }
}
const findShard = (chain: string) => shards.find(shard => shard.chainId === chain)
const shardName = (chain: string) => findShard(chain)?.name ?? 'Shard ' + chain
const txUrl = (chain: string, hash: string) => {
  const shard = findShard(chain)
  return shard ? shard.explorerUrl + '/tx/' + hash : undefined
}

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
  const { row } = props
  const { transfer, message, root } = row
  const destination = row.updateError ? undefined : row.destination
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
      detail: row.updateError && row.destination ? 'Rechecking the destination block…'
        : destination?.successful === false ? 'The destination deposit failed.' : undefined,
    },
  ]
})
</script>

<template>
  <div class="progress-body">
    <div class="progress-summary">
      <div class="progress-direction"><TransferDirection :direction="perspective.direction">{{ perspective.label }}</TransferDirection></div>
      <strong>{{ qkcAmount(row.transfer.amount) }}</strong>
    </div>
    <dl class="transfer-parties">
      <div v-for="party in parties" :key="party.label">
        <dt>{{ party.label }} · {{ shardName(party.chain) }}<span v-if="party.address.toLowerCase() === account.toLowerCase()"> (You)</span></dt>
        <dd>
          <a v-if="party.url" class="mono party-address" :href="party.url" target="_blank" rel="noopener noreferrer">{{ party.address }} <Icon name="external" /></a>
          <span v-else class="mono party-address">{{ party.address }}</span>
          <button type="button" class="copy-address" :aria-label="'Copy ' + party.label.toLowerCase() + ' address'"
            @click="copyAddress(party.label, party.address)">{{ copyResult?.label === party.label && copyResult.copied ? 'Copied' : 'Copy' }}</button>
        </dd>
      </div>
    </dl>
    <p v-if="copyResult && !copyResult.copied" class="copy-error" role="status">Could not copy. Select the address to copy it manually.</p>
    <span class="sr-only" role="status">{{ copyResult?.copied ? copyResult.label + ' address copied.' : '' }}</span>
    <span class="sr-only" aria-live="polite">{{ status }}</span>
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
    <p v-if="row.updateError" class="history-notice" role="status">Status update unavailable. Retrying automatically.</p>
  </div>
</template>

<style scoped>
.progress-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 16px var(--sheet-inset) 20px; }
.progress-summary { padding: 2px 3px 16px; border-bottom: 1px solid var(--hairline); }
.progress-direction { margin-bottom: 8px; }
.progress-summary strong { font-size: 24px; color: var(--text); letter-spacing: -.03em; overflow-wrap: anywhere; }
.transfer-parties { display: grid; gap: 12px; margin: 0; padding: 16px 3px; border-bottom: 1px solid var(--hairline); }
.transfer-parties dt { margin-bottom: 4px; color: var(--muted); font-size: 12px; }
.transfer-parties dd { display: flex; align-items: start; gap: 8px; margin: 0; }
.party-address { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 13px; line-height: 20px; user-select: text; }
.party-address .icon { width: 12px; height: 12px; vertical-align: -1px; }
.copy-address { flex: none; min-height: 28px; margin-top: -4px; padding: 3px 8px; border: 1px solid var(--line); border-radius: var(--pill-radius); background: var(--surface); color: var(--accent); font-size: 11px; line-height: 20px; }
.copy-address:hover { background: var(--tint); }
.copy-error { margin: 8px 3px 0; color: var(--muted); font-size: 12px; }
.transfer-steps { margin: 0; list-style: none; padding: 16px 3px 0; }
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
.history-notice { margin: 9px 0 4px; padding: 9px 10px; border-radius: 8px; background: var(--tint); color: var(--muted); font-size: 12px; line-height: 1.5; }
</style>
