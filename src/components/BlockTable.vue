<script setup lang="ts">
import type { RootBlock } from '../lib/root-rpc.ts'
import { integer, shortHash, timestamp, age } from '../lib/format.ts'
import Icon from './Icon.vue'

defineProps<{ blocks: RootBlock[] }>()
</script>

<template>
  <div class="table-scroll">
    <table class="block-table">
      <caption class="sr-only">Root Chain Blocks in Descending Height Order</caption>
      <thead>
        <tr>
          <th scope="col">Block</th>
          <th scope="col">Block Hash</th>
          <th scope="col">Age</th>
          <th scope="col" class="numeric">Shard Headers</th>
          <th scope="col" class="numeric">Size</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="block in blocks" :key="block.hash">
          <td class="block-height-cell">
            <RouterLink
              :to="`/block/${BigInt(block.number)}`"
              class="block-number"
            >
              <Icon name="block" /> {{ integer(block.number) }}
            </RouterLink>
          </td>
          <td class="mono block-hash">
            <RouterLink :to="`/block/${block.hash}`" :title="block.hash">{{ shortHash(block.hash) }}</RouterLink>
          </td>
          <td class="block-age">
            <time :datetime="new Date(Number(BigInt(block.timestamp)) * 1000).toISOString()" :title="timestamp(block.timestamp)">{{ age(block.timestamp) }}</time>
          </td>
          <td class="header-count numeric">
            <span class="compact-label" aria-hidden="true">Shard Headers</span>
            {{ block.shardBlockHeaders.length }}
          </td>
          <td class="block-size muted numeric">{{ integer(block.size) }} bytes</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
