<script setup lang="ts">
import { computed, ref, onActivated, onDeactivated, onUnmounted } from 'vue'
import { NCard, NConfigProvider, NTable } from 'naive-ui'
import { explorerTheme } from '../theme.ts'
import { getConfig } from '../config.ts'
import { useRequest } from '../composables/request.ts'
import { integer, shortHash, timestamp } from '../lib/format.ts'
import { rootRpc } from '../lib/root-rpc.ts'
import { difficulty, discountedDifficulty, interval, shardStats } from '../lib/overview.ts'
import DifficultyInfo from '../components/DifficultyInfo.vue'
import Icon from '../components/Icon.vue'
import RequestState from '../components/RequestState.vue'

const { shards } = getConfig()
const { data, loading, error, reload } = useRequest(async signal => {
  const latest = await rootRpc.latest(signal)
  if (!latest) return null
  const parent = BigInt(latest.number) > 0n ? await rootRpc.block(latest.parentHash, signal).catch(() => null) : null
  return { ...latest, elapsed: interval(latest.timestamp, parent?.timestamp) }
})

const shardRequests = shards.map(shard => ({
  shard,
  request: useRequest(signal => shardStats(shard.chainId, signal)),
}))
const rows = computed(() => shardRequests.map(({ shard, request }) => {
  const stats = request.error.value ? null : request.data.value
  return { ...shard, head: stats?.head, pending: stats?.pending ?? '—' }
}))

// Keep the layout stable once the first valid shard header arrives.
const showShardTable = computed<boolean>(previous => previous || rows.value.some(row => !!row.head))
const refreshing = ref(false)
const loadingShards = computed(() => refreshing.value || shardRequests.some(({ request }) => request.loading.value))

async function reloadShards() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await Promise.all(shardRequests.map(({ request }) => request.reload()))
  } finally {
    refreshing.value = false
  }
}

let timer: number
onActivated(() => {
  timer = window.setInterval(() => {
    if (document.hidden) return
    void reload()
    reloadShards()
  }, 15000)
})
onDeactivated(() => clearInterval(timer))
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <NConfigProvider class="dashboard" :theme-overrides="explorerTheme">
    <section>
      <h1>Root Chain</h1>
      <NCard class="card" :content-style="{ padding: 0 }">
        <RequestState :loading="loading" :error="error" :empty="!data" @retry="reload">
          <dl v-if="data" class="overview">
            <div class="height">
              <dt><Icon name="block" />Block height</dt>
              <dd><RouterLink :to="`/block/${BigInt(data.number)}`">{{ integer(data.number) }}</RouterLink></dd>
            </div>
            <div><dt><Icon name="difficulty" />Difficulty</dt><dd>{{ integer(data.difficulty) }}</dd></div>
            <div><dt><Icon name="clock" />Block time</dt><dd>{{ data.elapsed }}</dd></div>
            <div class="timestamp"><dt><Icon name="calendar" />Timestamp</dt><dd>{{ timestamp(data.timestamp) }}</dd></div>
            <div class="miner"><dt><Icon name="miner" />Miner</dt><dd class="mono">{{ data.miner }}</dd></div>
          </dl>
        </RequestState>
      </NCard>
    </section>

    <section v-if="rows.length">
      <h2>Shard Chains <span>{{ rows.length }}</span></h2>
      <NCard class="card shard-card" :content-style="{ padding: 0 }">
        <div v-if="!showShardTable" class="shard-state" role="status">
          <template v-if="loadingShards">
            <span class="spinner" aria-hidden="true" /><span class="sr-only">Loading shards</span>
          </template>
          <template v-else>
            <span>Shard data unavailable</span>
            <button class="button" @click="reloadShards">Retry</button>
          </template>
        </div>
        <div class="shard-list" :class="{ concealed: !showShardTable }" :inert="!showShardTable">
          <NTable :bordered="false" single-line>
            <colgroup>
              <col span="2"><col span="2" class="difficulty-col"><col><col span="2" class="wide"><col>
            </colgroup>
            <thead><tr>
              <th>Chain</th><th>Height</th><th>Difficulty</th><th>Staking Difficulty</th><th>Block time</th>
              <th>Miner</th><th>Timestamp</th><th>Pending Txs</th>
            </tr></thead>
            <tbody>
              <tr v-for="{ chainId, explorerUrl, head, posw, pending } in rows" :key="chainId">
                <td data-label="Chain"><a :href="explorerUrl">{{ chainId }}</a></td>
                <td data-label="Height"><a v-if="head" :href="`${explorerUrl}/block/${head.height}`">{{ integer(head.height) }}</a><span v-else>—</span></td>
                <td data-label="Difficulty"><DifficultyInfo v-if="head" :base="head.difficulty" :posw="posw" /><span v-else>—</span></td>
                <td data-label="Staking Difficulty">
                  <template v-if="!head || !posw">—</template>
                  <template v-else-if="posw.enabled">{{ difficulty(discountedDifficulty(head.difficulty, posw.divider)) }}</template>
                  <template v-else>N/A</template>
                </td>
                <td data-label="Block time">{{ head?.elapsed ?? '—' }}</td>
                <td data-label="Miner"><a v-if="head" class="mono" :href="`${explorerUrl}/address/${head.miner}`" :title="head.miner">{{ shortHash(head.miner, 5) }}</a><span v-else>—</span></td>
                <td data-label="Timestamp"><template v-if="head">{{ head.time.slice(11) }}<small>{{ head.time.slice(0, 10) }}</small></template><span v-else>—</span></td>
                <td data-label="Pending Txs" :class="{ muted: pending === '0' }">{{ pending }}</td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </NCard>
    </section>
  </NConfigProvider>
</template>

<style scoped>
.dashboard {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 32px;
  font-variant-numeric: tabular-nums;
}
h1, h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 16px;
}
h2 span {
  padding: 3px 8px;
  background: var(--selected);
  border-radius: var(--pill-radius);
  font-size: 12px;
  line-height: 16px;
  letter-spacing: normal;
}
.card {
  box-shadow: var(--card-shadow);
  overflow: hidden;
}
.shard-card { position: relative; }
.shard-list.concealed { visibility: hidden; }
.shard-state { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 16px; color: var(--muted); }
.shard-list { overflow-x: auto; }
.overview {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding-inline: var(--card-inset);
  margin: 0;
}
.overview > div {
  padding: 12px 0;
  display: grid;
  align-content: center;
  gap: 4px;
}
.overview > div:nth-child(n+3) { border-top: 1px solid var(--hairline); }
.overview > div:nth-child(odd):not(.miner) { padding-right: 12px; }
dt {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--muted);
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
}
dt .icon { width: 16px; height: 16px; color: var(--accent); }
dd { margin: 0; font-size: 16px; font-weight: 600; line-height: 22px; overflow-wrap: anywhere; }
.timestamp dd { font-size: 15px; font-weight: 500; }
.miner { grid-column: 1 / -1; }
.miner dd, td .mono { font: 400 13px/20px ui-monospace, monospace; }
.miner dd { word-break: break-all; text-wrap: balance; }
.dashboard :is(th, td) { text-align: center; }
.dashboard th { white-space: normal; font-size: 13px; line-height: 18px; }
.dashboard td { font-size: 14px; line-height: 20px; }
.dashboard tr:hover td { background: var(--tint); }
.dashboard td.muted { color: var(--muted); }
.dashboard tbody tr:last-child td { border-bottom: none; }
td:first-child a { font-weight: 600; }
small { display: block; color: var(--muted); font-size: 12px; line-height: 16px; }
@container (min-width: 711px) {
  .shard-list tbody tr { height: 62px; }
  .shard-list table { table-layout: fixed; width: 100%; }
  col { width: calc(100% / 11); }
  col.difficulty-col { width: calc(150% / 11); }
  col.wide { width: calc(200% / 11); }
  .dashboard :is(th, td) { padding-inline: 8px; }
}
@container (min-width: 711px) and (max-width: 890px) {
  .dashboard :is(th, td) { padding-inline: 6px; font-size: 12px; }
  td .mono { font-size: 12px; }
  .dashboard th { white-space: normal; }
}
@container (max-width: 710px) {
  colgroup { display: none; }
  .shard-list table, tbody { display: block; }
  thead { position: absolute; clip-path: inset(50%); width: 1px; overflow: hidden; }
  tr { display: grid; grid-template-columns: repeat(4, 1fr); grid-template-rows: 44px 60px; gap: 16px; border-top: 1px solid var(--hairline); padding: var(--card-inset); }
  tbody tr:first-child { border-top: none; }
  .dashboard tr td { padding: 0; border: none; }
  td::before { content: attr(data-label); display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
}
@container (max-width: 550px) {
  .dashboard { gap: 24px; }
  dd { font-size: 15px; }
  .timestamp dd { font-size: 14px; }
  .miner dd { font-size: 12px; }
  tr { grid-template-columns: 1fr 1fr; grid-template-rows: 57px 44px 44px 60px; padding: 16px; }
  tr td:nth-child(-n+2) { font-size: 15px; padding-bottom: 12px; border-bottom: 1px solid var(--hairline); }
}
</style>
