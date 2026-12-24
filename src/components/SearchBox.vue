<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { blockSelector } from '../lib/root-rpc.ts'
import Icon from './Icon.vue'

const input = ref('')
const error = ref('')
const router = useRouter()

function search() {
  try {
    const selector = blockSelector(input.value)
    error.value = ''
    void router.push(`/block/${selector}`)
  } catch (cause) {
    error.value = (cause as Error).message
  }
}
</script>

<template>
  <form class="search-box" role="search" @submit.prevent="search">
    <div class="search-input-wrap">
      <Icon class="search-icon" name="search" />
      <label class="sr-only" for="root-search">Root block number or hash</label>
      <input
        id="root-search"
        v-model="input"
        type="search"
        placeholder="Block number or hash"
        autocomplete="off"
        spellcheck="false"
        :aria-invalid="!!error"
        :aria-describedby="error ? 'search-error' : undefined"
        @input="error = ''"
      />
      <button type="submit" class="search-button">Search</button>
    </div>
    <p v-if="error" id="search-error" class="search-error" role="alert">{{ error }}</p>
  </form>
</template>
