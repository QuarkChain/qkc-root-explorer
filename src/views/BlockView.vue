<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useRequest } from '../composables/request.ts'
import { decodeChainId, rootRpc } from '../lib/root-rpc.ts'
import { integer, timestamp } from '../lib/format.ts'
import { getConfig } from '../config.ts'
import Icon from '../components/Icon.vue'
import RequestState from '../components/RequestState.vue'
import SearchBox from '../components/SearchBox.vue'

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
  ['Version', integer(block.value.version)],
  ['Miner', block.value.miner],
  ['Coinbase amount (raw)', integer(block.value.coinbaseAmount)],
  ['Difficulty', integer(block.value.difficulty)],
  ['Total difficulty', integer(block.value.totalDifficulty)],
  ['Size (SSZ)', `${integer(block.value.size)} bytes`],
  ['Shard header hash', block.value.shardHeaderHash],
  ['Nonce', block.value.nonce],
  ['Mix hash', block.value.mixHash],
  ['Extra data', block.value.extraData],
  ['Tracking data', block.value.trackingData],
  ['Signature', block.value.signature],
] : [])

const shards = computed(() => block.value?.shardBlockHeaders.map((header) => {
  const chainId = decodeChainId(header.extraData)
  const shard = config.shards.find((entry) => entry.chainId === chainId)
  return {
    ...header,
    chainId,
    url: shard ? `${shard.explorerUrl}/block/${header.hash}` : null,
    name: shard?.name,
  }
}) ?? [])
</script>

<template>
  <a v-if="previousList" :href="previousList" class="breadcrumb" @click.exact.prevent="$router.back()">← Root blocks</a>
  <RouterLink v-else to="/blocks" class="breadcrumb">← Root blocks</RouterLink>
  <h1 class="page-title">Root block <span v-if="block" class="muted">#{{ integer(block.number) }}</span></h1>

  <SearchBox />
  <RequestState :loading="loading" :error="error" :empty="!block" empty-text="Root block not found" @retry="reload">
    <template v-if="block">
      <section class="panel detail-panel">
        <div class="panel-heading">
          <h2>Overview</h2>
          <span class="tag">ROOT CHAIN</span>
        </div>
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
          <div><dt>Block hash</dt><dd class="mono">{{ block.hash }}</dd></div>
          <div><dt>Parent hash</dt><dd class="mono"><RouterLink v-if="height > 0n" :to="`/block/${block.parentHash}`">{{ block.parentHash }}</RouterLink><span v-else>{{ block.parentHash }} <span class="muted">(Genesis)</span></span></dd></div>
          <div><dt>Timestamp</dt><dd>{{ timestamp(block.timestamp) }} <span class="muted">({{ integer(block.timestamp) }})</span></dd></div>
          <div><dt>Shard block headers</dt><dd>{{ shards.length }}</dd></div>
          <div v-for="[label, value] in fields" :key="label"><dt>{{ label }}</dt><dd :class="{ mono: value?.startsWith('0x') }">{{ value }}</dd></div>
        </dl>
      </section>

      <section class="section-block">
        <div class="section-heading">
          <h2>Shard block headers <span class="count-badge">{{ shards.length }}</span></h2>
        </div>
        <div class="panel">
          <div v-if="!shards.length" class="request-state">This root block contains no shard block headers.</div>
          <div v-else class="table-scroll">
            <table>
              <caption class="sr-only">Shard block headers</caption>
              <thead>
                <tr>
                  <th scope="col">Shard</th>
                  <th scope="col">Chain ID</th>
                  <th scope="col">Block</th>
                  <th scope="col">Block hash</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(shard, index) in shards" :key="`${shard.hash}-${index}`">
                  <td>{{ shard.name ?? 'Unconfigured shard' }}</td>
                  <td class="mono">{{ shard.chainId ?? 'Unrecognized extraData' }}</td>
                  <td class="numeric">{{ integer(shard.number) }}</td>
                  <td class="mono hash-cell">
                    <a
                      v-if="shard.url"
                      :href="shard.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      :aria-label="`Open shard block ${shard.hash} in Blockscout`"
                    >{{ shard.hash }}</a>
                    <template v-else>{{ shard.hash }}<small class="muted">No explorer mapping configured</small></template>
                  </td>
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
