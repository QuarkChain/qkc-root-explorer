<script setup lang="ts">
import { ref } from 'vue'
import { NPopover } from 'naive-ui'
import type { PoSWConfig } from '../config.ts'
import { difficulty } from '../lib/overview.ts'
import { integer } from '../lib/format.ts'

defineProps<{ base: bigint; posw?: PoSWConfig }>()
const open = ref(false)
</script>

<template>
  <NPopover trigger="hover" placement="top" to=".app-shell" v-model:show="open">
    <template #trigger>
      <button class="difficulty-value" type="button" :aria-expanded="open"
        @focus="open = true" @blur="open = false" @click="open = true" @keydown.esc="open = false">
        {{ difficulty(base) }}
      </button>
    </template>
    <dl class="difficulty-facts">
      <dt>Base difficulty</dt><dd>{{ integer(base) }}</dd>
      <template v-if="posw?.enabled">
        <dt>Window size</dt><dd>{{ integer(BigInt(posw.windowSize)) }} blocks</dd>
        <dt>Base stake per block</dt><dd>{{ integer(posw.baseStakeQkc) }} QKC</dd>
        <dt>Difficulty divider</dt><dd>{{ posw.divider }}×</dd>
      </template>
      <template v-else><dt>PoSW</dt><dd>{{ posw ? 'Disabled' : 'Configuration unavailable' }}</dd></template>
    </dl>
  </NPopover>
</template>

<style scoped>
.difficulty-value { padding: 0; border: 0; background: transparent; color: inherit; font: inherit;
  font-variant-numeric: tabular-nums; cursor: default; }
.difficulty-facts { display: grid; grid-template-columns: auto auto; width: fit-content; max-width: 100%; gap: 4px 8px; margin: 0; font-size: 13px; }
.difficulty-facts dd { margin: 0; text-align: left; overflow-wrap: anywhere; }
</style>
