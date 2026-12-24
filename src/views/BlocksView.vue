<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useNetwork } from '../composables/network'
import { useRequest } from '../composables/request'
import { integer } from '../lib/format'
import BlockTable from '../components/BlockTable.vue'
import RequestState from '../components/RequestState.vue'

const route = useRoute()
const { network, rpc, query } = useNetwork()
const pageSize = 20n
const { data, loading, error, reload } = useRequest(() => [network.value.id, route.query.page, route.query.head], async (signal) => {
  const pageValue = route.query.page ?? '1'
  const headValue = route.query.head
  if (typeof pageValue !== 'string' || !/^[1-9]\d{0,9}$/.test(pageValue)) throw new Error('Invalid page number.')
  if (headValue !== undefined && (typeof headValue !== 'string' || !/^\d{1,10}$/.test(headValue) || BigInt(headValue) > 0xffffffffn)) throw new Error('Invalid pagination height.')
  const latest = await rpc.value.latest(signal)
  if (!latest) return null
  const page = BigInt(pageValue)
  const head = headValue !== undefined ? BigInt(headValue as string) : BigInt(latest.number)
  if (head > BigInt(latest.number)) throw new Error('The pagination height is ahead of the current chain. Open the latest blocks to reset.')
  const from = head - (page - 1n) * pageSize
  if (from < 0n) throw new Error('This page is outside the available block range.')
  const blocks = await rpc.value.page(from, Number(pageSize), signal)
  return { blocks, page, head, pages: (head + pageSize) / pageSize, from }
})
const pageQuery = computed(() => ({ ...query.value, head: data.value?.head.toString() }))
</script>

<template>
  <div class="page-title"><div><p class="eyebrow">ROOT CHAIN</p><h1>Root blocks</h1><p>Canonical root chain blocks, from newest to oldest.</p></div><RouterLink class="button" :to="{ path: '/blocks', query }" @click="route.query.page === undefined && route.query.head === undefined && reload()">Latest blocks</RouterLink></div>
  <div class="panel">
    <div class="panel-heading"><span>{{ data ? `Blocks ${integer(data.blocks[data.blocks.length - 1]!.number)} – ${integer(data.from)}` : 'Root block history' }}</span><button class="text-button" :disabled="loading" @click="reload">Refresh</button></div>
    <RequestState :loading="loading" :error="error" :empty="!data" @retry="reload"><BlockTable v-if="data" :blocks="data.blocks" /></RequestState>
    <nav v-if="data" class="pagination" aria-label="Block pages"><span class="muted">20 blocks per page</span><div><RouterLink v-if="data.page > 1n" class="button" :to="{ path: '/blocks', query: { ...pageQuery, page: (data.page - 1n).toString() } }">Previous</RouterLink><span v-else class="button disabled" aria-disabled="true">Previous</span><span class="page-indicator">Page {{ integer(data.page) }} of {{ integer(data.pages) }}</span><RouterLink v-if="data.page < data.pages" class="button" :to="{ path: '/blocks', query: { ...pageQuery, page: (data.page + 1n).toString() } }">Next</RouterLink><span v-else class="button disabled" aria-disabled="true">Next</span></div></nav>
  </div>
</template>
