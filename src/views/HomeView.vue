<script setup lang="ts">
import { getConfig } from '../config.ts'
import { useRequest } from '../composables/request.ts'
import { integer, timestamp } from '../lib/format.ts'
import { rootRpc } from '../lib/root-rpc.ts'
import SearchBox from '../components/SearchBox.vue'
import RequestState from '../components/RequestState.vue'
import BlockTable from '../components/BlockTable.vue'

const { name, shards } = getConfig()
const explorerHost = (url: string) => new URL(url).host

const { data, loading, error, reload } = useRequest(async (signal) => {
  const latest = await rootRpc.latest(signal)
  const blocks = latest ? await rootRpc.page(BigInt(latest.number), 6, signal) : []
  return { latest, blocks }
})
</script>

<template>
  <section class="hero">
    <div class="hero-copy">
      <p class="eyebrow">{{ name }}</p>
      <h1>Root chain overview</h1>
      <p class="hero-description">Explore root blocks and discover every shard in the QuarkChain network.</p>
    </div>
    <div class="hero-search"><SearchBox /><p>Root Chain search <span>·</span> Looking for transactions or accounts? Open a shard explorer below.</p></div>
  </section>

  <section class="stats-grid" aria-label="Network overview">
    <div class="stat">
      <span class="stat-label">Latest root block</span>
      <strong v-if="data?.latest"><RouterLink :to="`/block/${BigInt(data.latest.number)}`">{{ integer(data.latest.number) }}</RouterLink></strong>
      <strong v-else>{{ loading ? '…' : '—' }}</strong>
      <span class="stat-foot">{{ error ? 'RPC unavailable' : 'Root Chain' }}</span>
    </div>
    <div class="stat">
      <span class="stat-label">Connected explorers</span>
      <strong>{{ shards.length }} <small>shards</small></strong>
      <span class="stat-foot">Independent EVM chains</span>
    </div>
    <div class="stat">
      <span class="stat-label">Latest block time</span>
      <strong class="stat-time">{{ data?.latest ? timestamp(data.latest.timestamp).slice(11, 19) : loading ? '…' : '—' }} <small v-if="data?.latest">UTC</small></strong>
      <span class="stat-foot">{{ data?.latest ? timestamp(data.latest.timestamp).slice(0, 10) : 'Waiting for root chain data' }}</span>
    </div>
  </section>

  <section class="section-block">
    <div class="section-heading">
      <div><p class="eyebrow">ROOT CHAIN</p><h2>Latest blocks</h2></div>
      <div class="section-actions">
        <button class="text-button" :disabled="loading" @click="reload">Refresh</button>
        <RouterLink class="button" to="/blocks">View all blocks</RouterLink>
      </div>
    </div>
    <div class="panel">
      <RequestState :loading="loading" :error="error" :empty="!data?.blocks.length" @retry="reload">
        <BlockTable v-if="data" :blocks="data.blocks" />
      </RequestState>
    </div>
  </section>

  <section class="section-block" id="shards">
    <div class="section-heading">
      <div><p class="eyebrow">EXPLORE THE NETWORK</p><h2>Shard explorers</h2></div>
      <span class="muted section-note">Powered by Blockscout</span>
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
        <div class="shard-card-top">
          <span class="shard-symbol" aria-hidden="true">◇</span>
          <span class="tag">EVM SHARD</span>
        </div>
        <h3>{{ shard.name }}</h3>
        <p>Chain ID <span class="mono">{{ shard.chainId }}</span></p>
        <div class="shard-card-bottom">
          <span>Open Blockscout ↗</span>
          <span class="muted">{{ explorerHost(shard.explorerUrl) }}</span>
        </div>
      </a>
      <div v-if="!shards.length" class="panel request-state">No shard explorers are configured for this network.</div>
    </div>
  </section>
</template>
