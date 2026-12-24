<script setup lang="ts">
defineProps<{ loading: boolean; error: string; empty?: boolean; emptyText?: string }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <div v-if="loading" class="request-state" role="status"><span class="spinner" />Loading root chain data…</div>

  <div v-else-if="error" class="request-state error-state" role="alert">
    <strong>Unable to load root chain data</strong>
    <p>{{ error }}</p>
    <button class="button" @click="$emit('retry')">Try again</button>
  </div>

  <div v-else-if="empty" class="request-state">
    <strong>{{ emptyText || 'No blocks available' }}</strong>
    <p>The node has no data for this request.</p>
  </div>

  <slot v-else />
</template>
