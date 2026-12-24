<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useNetwork } from '../composables/network'
import { blockSelector } from '../lib/root-rpc'

defineProps<{ compact?: boolean }>()
const input = ref('')
const error = ref('')
const router = useRouter()
const { query, network } = useNetwork()
watch(network, () => { input.value = ''; error.value = '' })

function search() {
  try {
    const selector = blockSelector(input.value)
    error.value = ''
    void router.push({ path: `/block/${selector}`, query: query.value })
  } catch (cause) {
    error.value = (cause as Error).message
  }
}
</script>

<template>
  <form class="search-box" :class="{ compact }" role="search" @submit.prevent="search">
    <div class="search-input-wrap">
      <svg class="search-icon" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>
      <label class="sr-only" :for="compact ? 'compact-search' : 'root-search'">Root block number or hash</label>
      <input :id="compact ? 'compact-search' : 'root-search'" v-model="input" type="search" placeholder="Search by root block number or hash" autocomplete="off" spellcheck="false" :aria-invalid="!!error" :aria-describedby="error ? (compact ? 'compact-search-error' : 'search-error') : undefined" @input="error = ''" />
      <button type="submit" class="search-button">Search</button>
    </div>
    <p v-if="error" :id="compact ? 'compact-search-error' : 'search-error'" class="search-error" role="alert">{{ error }}</p>
  </form>
</template>
