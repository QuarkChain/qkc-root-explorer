<script setup lang="ts">
import type { RootBlock } from '../lib/root-rpc.ts'
import { integer, shortHash, timestamp, age } from '../lib/format.ts'

defineProps<{ blocks: RootBlock[] }>()
</script>

<template>
  <div class="table-scroll">
    <table>
      <caption class="sr-only">Root chain blocks in descending height order</caption>
      <thead>
        <tr>
          <th scope="col">Block</th>
          <th scope="col">Block hash</th>
          <th scope="col">Age</th>
          <th scope="col">Shard headers</th>
          <th scope="col">Size</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="block in blocks" :key="block.hash">
          <td>
            <RouterLink
              :to="`/block/${BigInt(block.number)}`"
              class="block-number"
            ><span class="block-icon" aria-hidden="true">◇</span>{{ integer(block.number) }}</RouterLink>
          </td>
          <td class="mono">
            <RouterLink :to="`/block/${block.hash}`" :title="block.hash">{{ shortHash(block.hash) }}</RouterLink>
          </td>
          <td>
            <time :datetime="new Date(Number(BigInt(block.timestamp)) * 1000).toISOString()" :title="timestamp(block.timestamp)">{{ age(block.timestamp) }}</time>
          </td>
          <td><span class="count-badge">{{ block.shardBlockHeaders.length }}</span></td>
          <td class="muted numeric">{{ integer(block.size) }} bytes</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
