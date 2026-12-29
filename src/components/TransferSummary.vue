<script setup lang="ts">
import { computed, ref } from 'vue'
import { NPopover } from 'naive-ui'
import { explorerTheme } from '../theme.ts'
import { integer, qkcAmount, shortHash } from '../lib/format.ts'
import { destinationFeeAtGasPrice } from '../lib/transfer.ts'
import Icon from './Icon.vue'

const props = defineProps<{ account: string; fee: ReturnType<typeof destinationFeeAtGasPrice> | null | undefined }>()
const feeInfoOpen = ref(false)
const feeLabel = computed(() => props.fee ? qkcAmount(props.fee.fee, 'short')
  : props.fee === undefined ? 'Estimating…' : 'Unavailable')
</script>

<template>
  <dl class="transfer-summary">
    <div v-if="account">
      <dt>Recipient</dt><dd class="mono" :title="account">{{ shortHash(account) }}</dd>
    </div>
    <div>
      <dt class="fee-label">
        Estimated destination fee
        <NPopover v-model:show="feeInfoOpen" trigger="hover" placement="top-start" to=".app-shell"
          :theme-overrides="explorerTheme.Popover">
          <template #trigger>
            <button class="fee-info-button" type="button" aria-label="How the destination fee is estimated"
              :aria-expanded="feeInfoOpen" :aria-describedby="feeInfoOpen ? 'destination-fee-info' : undefined"
              @focus="feeInfoOpen = true" @blur="feeInfoOpen = false" @click="feeInfoOpen = true"
              @keydown.esc="feeInfoOpen = false"><Icon name="info" /></button>
          </template>
          <div id="destination-fee-info" class="fee-info">
            <p>The destination shard uses gas to credit the transfer. The sender prepays this fee on the source shard.</p>
            <p v-if="fee" class="fee-formula">
              {{ integer(fee.gas) }} gas × {{ integer(fee.gasPrice) }} wei per gas (source gas price)
              ≈ {{ feeLabel }}
            </p>
            <p v-else>The estimate will update when the source shard’s gas price is available.</p>
            <p>MetaMask’s gas price is checked again before you sign.</p>
          </div>
        </NPopover>
      </dt>
      <dd :class="{ 'fee-pending': !fee }">{{ feeLabel }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.transfer-summary { margin: 0; padding-top: 12px; border-top: 1px solid var(--hairline); display: grid; gap: 6px; }
.transfer-summary div { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 3px 12px; }
.transfer-summary dt { color: var(--muted); font-size: 12px; }
.transfer-summary dd { margin: 0; color: var(--text); font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.transfer-summary .fee-pending { color: var(--muted); }
.fee-label { display: inline-flex; align-items: center; gap: 3px; }
.fee-info-button { display: inline-grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; color: var(--accent); background: transparent; cursor: help; }
.fee-info-button:hover { background: var(--tint); }
.fee-info-button .icon { width: 15px; height: 15px; }
.fee-info { max-width: min(300px, calc(100vw - 64px)); font-size: 13px; line-height: 20px; }
.fee-info p { margin: 0; overflow-wrap: anywhere; }
.fee-info p + p { margin-top: 8px; }
.fee-formula { color: var(--accent); font-variant-numeric: tabular-nums; }
</style>
