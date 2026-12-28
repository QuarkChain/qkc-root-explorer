<script setup lang="ts">
import { computed } from 'vue'
import type { LocationQuery } from 'vue-router'
import { useRequest } from '../composables/request.ts'
import { integer } from '../lib/format.ts'
import { MAX_ROOT_HEIGHT, rootRpc } from '../lib/root-rpc.ts'
import BlockTable from '../components/BlockTable.vue'
import RequestState from '../components/RequestState.vue'
import SearchBox from '../components/SearchBox.vue'

const { query } = defineProps<{ query: LocationQuery }>()
const pageSize = 10n

async function loadPage(signal: AbortSignal) {
  const pageValue = query.page ?? '1'
  const headValue = query.head
  if (typeof pageValue !== 'string' || !/^[1-9]\d{0,9}$/.test(pageValue)) throw new Error('Invalid page number.')
  if (headValue !== undefined && (typeof headValue !== 'string' || !/^\d{1,10}$/.test(headValue) || BigInt(headValue) > MAX_ROOT_HEIGHT)) {
    throw new Error('Invalid pagination height.')
  }

  const latest = await rootRpc.latest(signal)
  if (!latest) return null

  const page = BigInt(pageValue)
  // Pin the starting height so new blocks do not shift the contents between pages.
  const head = headValue !== undefined ? BigInt(headValue) : BigInt(latest.number)
  if (head > BigInt(latest.number)) {
    throw new Error('The pagination height is ahead of the current chain. Open the latest blocks to reset.')
  }
  const from = head - (page - 1n) * pageSize
  if (from < 0n) throw new Error('This page is outside the available block range.')

  const blocks = await rootRpc.page(from, Number(pageSize), signal)
  return { blocks, page, head, pages: (head + pageSize) / pageSize, from }
}

const { data, loading, error, reload } = useRequest(loadPage)

const pageQuery = computed(() => ({ head: data.value?.head.toString() }))
</script>

<template>
  <header class="blocks-header">
    <SearchBox />
    <h1>Root blocks</h1>
  </header>
  <div class="panel blocks-panel">
    <div class="panel-heading">
      <span>{{ data ? `Blocks ${integer(data.blocks[data.blocks.length - 1]!.number)} – ${integer(data.from)}` : 'Root block history' }}</span>
      <RouterLink
        v-if="query.page !== undefined || query.head !== undefined"
        class="latest-link"
        to="/blocks"
      >Latest blocks ↑</RouterLink>
    </div>

    <RequestState :loading="loading" :error="error" :empty="!data" @retry="reload">
      <BlockTable v-if="data" :blocks="data.blocks" />
    </RequestState>

    <nav v-if="data" class="pagination" aria-label="Block pages">
      <span class="muted page-size">{{ pageSize }} blocks per page</span>
      <div>
        <RouterLink v-if="data.page > 1n" class="button" :to="{ path: '/blocks', query: { ...pageQuery, page: (data.page - 1n).toString() } }">Previous</RouterLink>
        <span v-else class="button disabled" aria-disabled="true">Previous</span>
        <span class="page-indicator">Page {{ integer(data.page) }} of {{ integer(data.pages) }}</span>
        <RouterLink v-if="data.page < data.pages" class="button" :to="{ path: '/blocks', query: { ...pageQuery, page: (data.page + 1n).toString() } }">Next</RouterLink>
        <span v-else class="button disabled" aria-disabled="true">Next</span>
      </div>
    </nav>
  </div>
</template>

<style scoped>
.blocks-header { display: grid; gap: 24px; margin-bottom: 16px; }
.blocks-header .search-box { width: 100%; }
.blocks-header h1 { margin: 0; }
</style>
