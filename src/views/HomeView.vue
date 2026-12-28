<script setup lang="ts">
import { getConfig } from '../config.ts'
import { useRequest } from '../composables/request.ts'
import { integer, timestamp } from '../lib/format.ts'
import { rootRpc } from '../lib/root-rpc.ts'
import SearchBox from '../components/SearchBox.vue'
import Icon from '../components/Icon.vue'
import RequestState from '../components/RequestState.vue'
import BlockTable from '../components/BlockTable.vue'

const { shards } = getConfig()

const { data, loading, error, reload } = useRequest(async (signal) => {
  const latest = await rootRpc.latest(signal)
  const blocks = latest ? await rootRpc.page(BigInt(latest.number), 6, signal) : []
  return { latest, blocks }
})
</script>

<template>
  <div class="page-header">
    <h1>Root chain explorer</h1>
    <SearchBox />
  </div>

  <section class="stats-grid" aria-label="Network overview">
    <div class="stat stat-primary">
      <span class="stat-label"><Icon name="block" /> Latest root block</span>
      <strong v-if="data?.latest">
        <RouterLink :to="`/block/${BigInt(data.latest.number)}`">{{ integer(data.latest.number) }}</RouterLink>
      </strong>
      <strong v-else>{{ loading ? '…' : '—' }}</strong>
    </div>
    <div class="stat">
      <span class="stat-label"><Icon name="shards" /> Configured shards</span>
      <strong>{{ shards.length }}</strong>
    </div>
    <div class="stat">
      <span class="stat-label"><Icon name="clock" /> Latest block time</span>
      <strong v-if="data?.latest" :title="timestamp(data.latest.timestamp)">
        {{ timestamp(data.latest.timestamp).slice(11, 19) }} <small>UTC</small>
      </strong>
      <strong v-else>{{ loading ? '…' : '—' }}</strong>
    </div>
  </section>

  <section class="section-block">
    <div class="section-heading">
      <h2>Latest blocks</h2>
      <RouterLink to="/blocks">View all blocks →</RouterLink>
    </div>
    <div class="panel">
      <RequestState :loading="loading" :error="error" :empty="!data?.blocks.length" @retry="reload">
        <BlockTable v-if="data" :blocks="data.blocks" />
      </RequestState>
    </div>
  </section>
</template>
