<script setup lang="ts">
import { toRef } from 'vue'
import { getConfig } from '../config.ts'
import TransferForm from '../components/TransferForm.vue'
import TransferHistory from '../components/TransferHistory.vue'
import { useTransferWallet } from '../composables/transfer-wallet.ts'
import { useTransferHistory } from '../composables/transfer-history.ts'

const { network, shards, xShardOutboxAddress } = getConfig()
const wallet = useTransferWallet()
const { rows, loading, historyError, remember } = useTransferHistory(
  toRef(wallet.state, 'account'), network, shards.map(shard => shard.chainId), xShardOutboxAddress,
)
</script>

<template>
  <div class="page-header transfer-header"><h1>Cross-shard transfer</h1></div>
  <section class="transfer-stage">
    <div v-if="xShardOutboxAddress && shards.length > 1" class="panel transfer-card">
      <div class="transfer-card-header">
        <TransferHistory :account="wallet.state.account" :rows="rows" :shards="shards" :wallet-checking="wallet.state.checking"
          :loading="loading" :history-error="historyError" />
      </div>
      <TransferForm :wallet="wallet" :outbox="xShardOutboxAddress" :on-submitted="remember" />
    </div>
    <p v-else class="panel request-state">Cross-shard transfers are unavailable on this network.</p>
  </section>
</template>

<style scoped>
.transfer-header { margin-bottom: clamp(48px, 8.8cqi, 86px); }
.transfer-header h1 { margin: 0; text-wrap: balance; }
.transfer-stage { display: grid; justify-items: center; }
.transfer-card { width: min(100%, 540px); padding: clamp(18px, 4cqi, 30px); }
.transfer-card-header { display: flex; justify-content: flex-end; margin-bottom: 14px; }
</style>
