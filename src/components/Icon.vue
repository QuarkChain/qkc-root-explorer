<script setup lang="ts">
const paths = {
  check: 'm5 12 4 4L19 6',
  close: 'm6 6 12 12M18 6 6 18',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  history: 'M3 11a9 9 0 1 1 2 7m-2-7V5m0 6h6m3-4v5l3 2',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-8h.01',
  transfer: 'M3 8h17l-4-4M21 16H4l4 4',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  chain: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.8M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.8-1.8',
  block: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10',
  shards: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  difficulty: 'M3 18a10 10 0 1 1 18 0M12 14l5-5M5 12h1m6-6v1m6 5h1M10.5 15a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0Z',
  calendar: 'M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM8 3v4m8-4v4M4 10h16m-12 4h2m4 0h2',
  miner: 'M3 17a9 9 0 0 1 6-8M15 9a9 9 0 0 1 6 8M9 13V7h6v6M2 17h20v3H2Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  external: 'M6 18 18 6M7 6h11v11',
  down: 'm6 9 6 6 6-6',
  left: 'm15 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  moon: 'M21 13a9 9 0 1 1-10-10 7.5 7.5 0 0 0 10 10Z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5',
}

defineProps<{ name: keyof typeof paths }>()
</script>

<template>
  <svg
    class="icon" width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
  >
    <path :d="paths[name]" />
  </svg>
</template>
