<script setup lang="ts">
import { getConfig } from '../config.ts'
import { useRequest } from '../composables/request.ts'
import { integer, timestamp } from '../lib/format.ts'
import { rootRpc } from '../lib/root-rpc.ts'
import Icon from '../components/Icon.vue'
import RequestState from '../components/RequestState.vue'
import BlockTable from '../components/BlockTable.vue'

const { shards } = getConfig()
const explorerHost = (url: string) => new URL(url).host

const { data, loading, error, reload } = useRequest(async (signal) => {
  const latest = await rootRpc.latest(signal)
  const blocks = latest ? await rootRpc.page(BigInt(latest.number), 6, signal) : []
  return { latest, blocks }
})
</script>

<template>
  <h1 class="page-title">Root Chain</h1>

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

  <section class="section-block" id="shards">
    <div class="section-heading">
      <h2>Shard explorers</h2>
      <span class="muted">Blockscout</span>
    </div>
    <div class="shards-grid">
      <a
        v-for="shard in shards"
        :key="shard.chainId"
        :href="shard.explorerUrl"
        class="shard-card"
        target="_blank"
        rel="noopener noreferrer"
      >
        <Icon name="shards" class="shard-symbol" />
        <div>
          <h3>{{ shard.name }}</h3>
          <p>Chain ID {{ shard.chainId }} · {{ explorerHost(shard.explorerUrl) }}</p>
        </div>
        <Icon class="external-arrow" name="external" />
      </a>
      <div v-if="!shards.length" class="panel request-state">No shard explorers are configured for this network.</div>
    </div>
  </section>
</template>
