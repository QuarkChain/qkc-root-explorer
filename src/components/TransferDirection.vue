<script setup lang="ts">
defineProps<{ direction: 'incoming' | 'outgoing' | 'self' }>()
</script>

<template>
  <span class="transfer-direction" :data-direction="direction"><slot /></span>
</template>

<style scoped>
.transfer-direction {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 52px;
  min-height: 24px;
  padding: 2px 9px;
  border: 1px solid color-mix(in srgb, var(--direction-color) 24%, var(--surface));
  border-radius: var(--pill-radius);
  background: color-mix(in srgb, var(--direction-color) 14%, var(--surface));
  color: var(--direction-color);
  font-size: 11px;
  line-height: 18px;
  font-weight: 600;
  white-space: nowrap;
}
[data-direction="incoming"] { --direction-color: var(--transfer-incoming); }
[data-direction="outgoing"] { --direction-color: var(--transfer-outgoing); }
[data-direction="self"] { --direction-color: var(--transfer-self); }
</style>
