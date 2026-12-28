<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useRequest } from '../composables/request.ts'
import { decodeChainId, rootRpc } from '../lib/root-rpc.ts'
import { integer, qkcAmount, shortHash, timestamp } from '../lib/format.ts'
import { getConfig } from '../config.ts'
import Icon from '../components/Icon.vue'
import RequestState from '../components/RequestState.vue'

const { selector } = defineProps<{ selector: string }>()
const previous = useRouter().options.history.state.back
const previousList = typeof previous === 'string' && /^\/blocks(?:[?#]|$)/.test(previous) ? previous : null
const config = getConfig()

const { data: block, loading, error, reload } = useRequest(
  (signal) => rootRpc.block(selector, signal),
)
const { data: latest } = useRequest((signal) => rootRpc.latest(signal))
const height = computed(() => BigInt(block.value?.number ?? 0))
const hasNext = computed(() => latest.value !== null && height.value < BigInt(latest.value.number))

const fields = computed(() => block.value ? [
  { label: 'Version', value: integer(block.value.version) },
  { label: 'Miner', value: block.value.miner, group: 'advanced' },
  { label: 'Coinbase amount', value: qkcAmount(block.value.coinbaseAmount), amount: true },
  { label: 'Difficulty', value: integer(block.value.difficulty) },
  { label: 'Total difficulty', value: integer(block.value.totalDifficulty) },
  { label: 'Size (SSZ)', value: `${integer(block.value.size)} bytes` },
  { label: 'Shard header hash', value: block.value.shardHeaderHash, group: 'hash' },
  { label: 'Nonce', value: block.value.nonce },
  { label: 'Mix hash', value: block.value.mixHash, group: 'hash' },
  { label: 'Extra data', value: block.value.extraData, group: 'advanced' },
  { label: 'Tracking data', value: block.value.trackingData, group: 'advanced' },
  { label: 'Signature', value: block.value.signature, group: 'advanced' },
] : [])

const hashes = computed<{ label: string; value: string; to?: string; genesis?: boolean }[]>(() => block.value ? [
  { label: 'Block hash', value: block.value.hash },
  {
    label: 'Parent hash',
    value: block.value.parentHash,
    to: height.value > 0n ? `/block/${block.value.parentHash}` : undefined,
    genesis: height.value === 0n,
  },
  ...fields.value.filter(({ group }) => group === 'hash'),
] : [])
const advancedFields = computed(() => fields.value.filter(({ group }) => group === 'advanced'))
const copyResult = ref<{ label: string; copied: boolean }>()

async function copyHash(label: string, value: string) {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(value)
    } else {
      // The explorer can also be served over plain HTTP on a LAN.
      const focused = document.activeElement
      const input = document.createElement('textarea')
      input.value = value
      input.readOnly = true
      input.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
      document.body.append(input)
      try {
        input.focus({ preventScroll: true })
        input.select()
        if (!document.execCommand('copy')) throw new Error('Copy failed')
      } finally {
        input.remove()
        if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
      }
    }
    copyResult.value = { label, copied: true }
  } catch {
    copyResult.value = { label, copied: false }
  }
}

const shards = computed(() => block.value?.shardBlockHeaders.map((header) => {
  const chainId = decodeChainId(header.extraData)
  const shard = config.shards.find((entry) => entry.chainId === chainId)
  return {
    ...header,
    chainId,
    url: shard ? `${shard.explorerUrl}/block/${header.hash}` : null,
    minerUrl: shard && header.miner ? `${shard.explorerUrl}/address/${header.miner}` : null,
  }
}) ?? [])
</script>

<template>
  <div class="page-header">
    <div>
      <a v-if="previousList" :href="previousList" class="breadcrumb" @click.exact.prevent="$router.back()">← Root blocks</a>
      <RouterLink v-else to="/blocks" class="breadcrumb">← Root blocks</RouterLink>
      <h1>Root block <span v-if="block" class="muted">#{{ integer(block.number) }}</span></h1>
    </div>
  </div>

  <RequestState :loading="loading" :error="error" :empty="!block" empty-text="Root block not found" @retry="reload">
    <template v-if="block">
      <section class="panel detail-panel" aria-label="Block overview">
        <dl class="details">
          <div>
            <dt>Block height</dt>
            <dd class="block-height">
              <RouterLink
                v-if="height > 0n"
                class="block-step"
                :to="`/block/${height - 1n}`"
                aria-label="Previous block"
                title="Previous block"
              ><Icon name="left" /></RouterLink>
              <span v-else class="block-step" aria-hidden="true"><Icon name="left" /></span>
              <strong>{{ integer(block.number) }}</strong>
              <RouterLink
                v-if="hasNext"
                class="block-step"
                :to="`/block/${height + 1n}`"
                aria-label="Next block"
                title="Next block"
              ><Icon name="right" /></RouterLink>
              <span v-else class="block-step" aria-hidden="true"><Icon name="right" /></span>
            </dd>
          </div>
          <div class="detail-desktop-row"><dt>Block hash</dt><dd class="mono">{{ block.hash }}</dd></div>
          <div class="detail-desktop-row"><dt>Parent hash</dt><dd class="mono"><RouterLink v-if="height > 0n" :to="`/block/${block.parentHash}`">{{ block.parentHash }}</RouterLink><span v-else>{{ block.parentHash }} <span class="muted">(Genesis)</span></span></dd></div>
          <div><dt>Timestamp</dt><dd>{{ timestamp(block.timestamp) }}</dd></div>
          <div><dt>Shard block headers</dt><dd>{{ shards.length }}</dd></div>
          <div v-for="{ label, value, group, amount } in fields" :key="label" :class="{ 'detail-desktop-row': group, 'amount-row': amount }">
            <dt>{{ label }}</dt>
            <dd :class="{ mono: value.startsWith('0x') }">{{ value }}</dd>
          </div>
        </dl>
      </section>

      <section class="panel detail-mobile-panel" aria-labelledby="block-hashes-heading">
        <div class="panel-heading"><h2 id="block-hashes-heading">Hashes</h2></div>
        <div v-for="{ label, value, to, genesis } in hashes" :key="label" class="detail-hash-row">
          <details>
            <summary class="detail-hash-summary">
              <span class="detail-field-label">{{ label }}</span>
              <span class="mono detail-hash-preview">{{ shortHash(value) }}</span>
              <Icon name="down" />
            </summary>
            <p class="mono detail-hash-value">
              <RouterLink v-if="to" :to="to">{{ value }}</RouterLink>
              <template v-else>{{ value }}</template>
              <span v-if="genesis" class="muted"> (Genesis)</span>
            </p>
          </details>
          <button type="button" class="button detail-copy-button" :aria-label="`Copy ${label.toLowerCase()}`" @click="copyHash(label, value)">
            {{ copyResult?.label === label && copyResult.copied ? 'Copied' : 'Copy' }}
          </button>
          <p v-if="copyResult?.label === label && !copyResult.copied" class="detail-copy-error" role="alert">
            Expand to select and copy the value.
          </p>
        </div>
        <span class="sr-only" role="status">{{ copyResult?.copied ? `${copyResult.label} copied.` : '' }}</span>
      </section>

      <details class="panel detail-mobile-panel detail-advanced">
        <summary class="panel-heading">Advanced <Icon name="down" /></summary>
        <dl class="detail-advanced-fields">
          <div v-for="{ label, value } in advancedFields" :key="label">
            <dt class="detail-field-label">{{ label }}</dt>
            <dd class="mono">{{ value }}</dd>
          </div>
        </dl>
      </details>

      <section class="section-block">
        <div class="section-heading">
          <h2>Shard block headers <span class="count-badge">{{ shards.length }}</span></h2>
        </div>
        <div class="panel">
          <div v-if="!shards.length" class="request-state">This root block contains no shard block headers.</div>
          <div v-else class="table-scroll">
            <table class="shard-table">
              <caption class="sr-only">Shard block headers</caption>
              <colgroup>
                <col>
                <col class="shard-hash-col">
                <col span="2">
                <col class="shard-miner-col">
                <col class="shard-time-col">
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Chain ID</th>
                  <th scope="col">Block hash</th>
                  <th scope="col">Height</th>
                  <th scope="col">Difficulty</th>
                  <th scope="col">Miner</th>
                  <th scope="col">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(shard, index) in shards" :key="`${shard.hash}-${index}`">
                  <td>
                    <template v-if="shard.chainId">{{ shard.chainId }}</template>
                    <span v-else class="muted">Unrecognized extraData</span>
                  </td>
                  <td class="mono hash-cell">
                    <component
                      :is="shard.url ? 'a' : 'span'"
                      :title="shard.hash"
                      v-bind="shard.url ? {
                        href: shard.url,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        'aria-label': `Open shard block ${shard.hash} in Blockscout`,
                      } : {}"
                    >
                      {{ shortHash(shard.hash, 5) }}
                      <Icon v-if="shard.url" class="external-arrow" name="external" />
                    </component>
                    <small v-if="!shard.url" class="muted">No explorer mapping configured</small>
                  </td>
                  <td>{{ integer(shard.number) }}</td>
                  <td>{{ shard.mixHash ? integer(shard.mixHash) : '—' }}</td>
                  <td class="mono">
                    <a v-if="shard.miner && shard.minerUrl" :href="shard.minerUrl" :title="shard.miner" target="_blank" rel="noopener noreferrer">{{ shortHash(shard.miner, 5) }}</a>
                    <span v-else-if="shard.miner" :title="shard.miner">{{ shortHash(shard.miner, 5) }}</span>
                    <span v-else>—</span>
                  </td>
                  <td>{{ timestamp(shard.timestamp) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <p class="table-note">Shard block links open the configured Blockscout explorer for that Chain ID.</p>
      </section>
    </template>
  </RequestState>
</template>
