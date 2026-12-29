import { computed, ref, shallowReactive, watch, type Ref } from 'vue'
import {
  loadHistoryRows, loadShardCheckpoint, removeHistoryRow, saveHistoryRow, saveShardCheckpoint, type TransferRow,
} from '../lib/transfer-history-cache.ts'
import {
  destinationReceipt, historyCutoff, messageKey,
  scanShardHistory, shareRootReads, submittedMessage, transactionKey,
  type OutboxMessage, type RootProgress, type ShardHistory, type Transfer,
} from '../lib/xshard.ts'

const STATUS_INTERVAL = 12_000
const HISTORY_INTERVAL = 40_000
const PARALLEL_REQUESTS = 4

export function transferStatus(row: TransferRow): string {
  if (row.sourceFailed) return 'Source transaction failed'
  if (row.updateError && !row.message) return 'Status unavailable'
  if (row.checking) return 'Checking confirmations'
  if (!row.message) return 'Waiting for source shard'
  if (!row.root) return 'Waiting for root chain'
  if (row.destination) return row.destination.successful ? 'Received' : 'Destination transfer failed'
  return 'Waiting for destination shard'
}

async function eachConcurrent<T>(items: T[], signal: AbortSignal, action: (item: T) => Promise<void>) {
  let index = 0
  await Promise.all(Array.from({ length: Math.min(items.length, PARALLEL_REQUESTS) }, async () => {
    while (index < items.length && !signal.aborted) await action(items[index++])
  }))
}

function isSameSubmission(event: OutboxMessage, transfer: Transfer) {
  return event.from === transfer.from && event.to === transfer.to &&
    event.destination === transfer.destination && event.amount === transfer.amount
}

function statusInterval(timestamp: number, now: number) {
  const age = now - timestamp * 1000
  if (age >= 10 * 60_000) return 60_000
  if (age >= 2 * 60_000) return 30_000
  return STATUS_INTERVAL
}

export function useTransferHistory(account: Ref<string>, network: string, chains: string[], outbox?: string) {
  const chainSet = new Set(chains)
  const contract = outbox?.toLowerCase() ?? ''
  const cutoff = ref(historyCutoff())
  const records = shallowReactive(new Map<string, TransferRow>())
  const visibleDuringLoad = shallowReactive(new Set<string>())
  const loading = ref(false)
  const historyError = ref(false)
  const submissions = new Map<string, Transfer>()
  let refreshStatuses: (() => void) | undefined
  const storageKey = (address: string) => 'qkc-xshard-history-v1:' + network + ':' + contract + ':' + address

  // Earlier versions kept submitted hashes after the tab session ended.
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('qkc-xshard-v1:')) localStorage.removeItem(key)
    }
  } catch {
    // Browser storage can be disabled.
  }
  const rows = computed(() => [...records.values()]
    .filter(row => row.transfer.timestamp >= cutoff.value && (!loading.value || visibleDuringLoad.has(row.id)))
    .sort((a, b) => b.transfer.timestamp - a.transfer.timestamp))

  function remember(transfer: Transfer) {
    if (transfer.timestamp < historyCutoff()) return
    const id = transactionKey(transfer)
    const key = storageKey(transfer.from)
    const active = account.value.toLowerCase() === transfer.from && !!refreshStatuses
    const existing = active ? records : loadHistoryRows(key, transfer.from, chainSet, historyCutoff())
    // A scan can discover the event before the wallet returns its transaction hash.
    const discovered = [...existing.values()].find(row => row.message && transactionKey(row.transfer) === id &&
      isSameSubmission(row.message, transfer))
    const previous = discovered ?? existing.get(id)
    const row = previous ? { ...previous, id } : { id, transfer }
    submissions.set(key + ':' + id, transfer)
    saveHistoryRow(key, row)
    if (discovered && discovered.id !== id) {
      removeHistoryRow(key, discovered.id)
      existing.delete(discovered.id)
    }
    if (active) {
      visibleDuringLoad.add(id)
      records.set(id, row)
      refreshStatuses?.()
    }
  }

  watch(() => account.value.toLowerCase(), (address, _previous, onCleanup) => {
    records.clear()
    visibleDuringLoad.clear()
    loading.value = false
    historyError.value = false
    cutoff.value = historyCutoff()
    if (!address || !contract) return
    loading.value = true
    const key = storageKey(address)
    const checkpointKey = (chain: string) => key + ':checkpoint:' + chain
    const history = new Map<string, ShardHistory>()
    const checkedAt = new Map<string, number>()
    const rootCursors = new Map<string, RootProgress>()
    const controller = new AbortController()
    const { signal } = controller
    let historyTimer: ReturnType<typeof setTimeout>
    let statusTimer: ReturnType<typeof setTimeout>
    let refreshing = false
    let runAgain = false
    let firstScanFinished = false

    function commit(row: TransferRow) {
      saveHistoryRow(key, row)
      records.set(row.id, row)
      return row
    }

    function remove(id: string) {
      removeHistoryRow(key, id)
      records.delete(id)
      visibleDuringLoad.delete(id)
      checkedAt.delete(id)
      rootCursors.delete(id)
    }

    for (const [id, row] of loadHistoryRows(key, address, chainSet, cutoff.value)) records.set(id, row)
    for (const [stored, transfer] of submissions) {
      const id = transactionKey(transfer)
      if (transfer.timestamp < cutoff.value) submissions.delete(stored)
      else if (stored === key + ':' + id && !records.has(id)) commit({ id, transfer })
    }
    for (const id of records.keys()) visibleDuringLoad.add(id)
    for (const chain of chains) {
      const checkpoint = loadShardCheckpoint(checkpointKey(chain), address, chain, chainSet)
      if (checkpoint) history.set(chain, checkpoint)
    }

    function acceptEvent(event: OutboxMessage) {
      if (event.timestamp < cutoff.value || !chainSet.has(event.destination)) return
      const local = records.get(transactionKey(event))
      const id = local && isSameSubmission(event, local.transfer) ? local.id : messageKey(event)
      const previous = records.get(id)
      if (previous?.destination?.successful || (previous?.message && messageKey(previous.message) === messageKey(event))) return
      checkedAt.delete(id)
      rootCursors.delete(id)
      return commit({ id, transfer: event, message: event })
    }

    // A checkpoint may contain a discovery made just before the tab was refreshed.
    for (const shard of history.values()) {
      for (const event of shard.messages) acceptEvent(event)
    }

    function reconcileReorg(chain: string, scan: ShardHistory) {
      const canonicalEvents = new Set(scan.messages.map(messageKey))
      for (const row of [...records.values()]) {
        if (row.destination?.successful) continue
        if (row.transfer.source === chain &&
            (row.sourceFailed || (row.message && !canonicalEvents.has(messageKey(row.message))))) {
          remove(row.id)
          if (row.id === transactionKey(row.transfer)) commit({ id: row.id, transfer: row.transfer })
        } else if (row.transfer.destination === chain && row.message) {
          checkedAt.delete(row.id)
          // Replacing the row also invalidates any receipt read that started on the old fork.
          if (row.destination) commit({ ...row, destination: undefined, updateError: false })
          else records.set(row.id, { ...row })
        }
      }
    }

    const pending = (row: TransferRow) => row.transfer.timestamp >= cutoff.value && !row.sourceFailed && !row.destination

    async function checkStatuses() {
      refreshing = true
      runAgain = false
      const publish = firstScanFinished
      cutoff.value = historyCutoff()
      const roots = shareRootReads()

      async function refreshRow(initial: TransferRow) {
        let row = initial
        const current = () => !signal.aborted && records.get(row.id) === row && row.transfer.timestamp >= historyCutoff()
        const now = Date.now()
        const last = checkedAt.get(row.id)
        if (!current() || (last !== undefined && now - last < statusInterval(row.transfer.timestamp, now))) return
        checkedAt.set(row.id, now)
        try {
          if (!row.message) {
            const outcome = await submittedMessage(row.transfer, contract, signal)
            if (!current()) return
            if (!outcome?.message) {
              if (outcome?.failed || row.updateError) commit({ ...row, sourceFailed: outcome?.failed, updateError: false })
              return
            }
            row = commit({ ...row, message: outcome.message, transfer: outcome.message, updateError: false })
          }
          const event = row.message!
          const knownRoot = row.root
          // For newly discovered history, overlap the first receipt read with root discovery.
          const early = !knownRoot && last === undefined && row.id === messageKey(event)
            ? Promise.allSettled([destinationReceipt(event, signal)]) : undefined
          if (!knownRoot) {
            const { canonical, root } = await roots.confirmation(event, rootCursors.get(row.id), signal)
            if (!current()) return
            if (!canonical) {
              remove(row.id)
              if (row.id === transactionKey(event)) commit({ id: row.id, transfer: row.transfer })
              return
            }
            if (root) rootCursors.set(row.id, root)
            if (root?.included) row = commit({ ...row, root: root.block, checking: false, updateError: false })
          }

          const result = early ? (await early)[0] : undefined
          if (!current()) return
          if (result?.status === 'rejected') throw result.reason
          const receipt = result ? result.value : row.root ? await destinationReceipt(event, signal) : null
          if (!current()) return
          if (receipt && knownRoot) {
            const block = await roots.block(knownRoot.height.toString(), signal)
            if (!current()) return
            if (!block) throw new Error('Root block temporarily unavailable')
            if (block.hash.toLowerCase() !== knownRoot.hash) {
              rootCursors.delete(row.id)
              commit({ ...row, root: undefined, checking: true, updateError: false })
              return
            }
          }
          const checking = !row.root && (!!receipt || !!row.checking)
          if (receipt && row.root) commit({ ...row, destination: receipt, checking: false, updateError: false })
          else if (row.updateError || checking !== !!row.checking) commit({ ...row, checking, updateError: false })
        } catch {
          if (current() && !row.updateError) commit({ ...row, updateError: true })
        }
      }

      try {
        await eachConcurrent([...records.values()].filter(pending), signal, refreshRow)
      } finally {
        refreshing = false
        if (!signal.aborted) {
          if (publish) loading.value = false
          if (runAgain || [...records.values()].some(pending)) statusTimer = setTimeout(requestStatuses, runAgain ? 0 : STATUS_INTERVAL)
        }
      }
    }

    function requestStatuses() {
      if (signal.aborted) return
      if (refreshing) {
        runAgain = true
        return
      }
      clearTimeout(statusTimer)
      void checkStatuses()
    }

    async function scanHistory() {
      const since = historyCutoff()
      cutoff.value = since
      for (const row of records.values()) {
        if (row.transfer.timestamp < since) remove(row.id)
      }
      let failed = false
      await eachConcurrent(chains, signal, async chain => {
        try {
          const scan = await scanShardHistory(chain, address, contract, since, history.get(chain), signal)
          if (signal.aborted) return
          if (scan.reorganized) reconcileReorg(chain, scan)
          let discovered = false
          for (const event of scan.messages) {
            if (acceptEvent(event)) discovered = true
          }
          history.set(chain, scan)
          saveShardCheckpoint(checkpointKey(chain), scan)
          if (!firstScanFinished && !refreshing && discovered) requestStatuses()
        } catch {
          failed = true
        }
      })
      if (signal.aborted) return
      firstScanFinished = true
      historyError.value = failed
      requestStatuses()
      historyTimer = setTimeout(scanHistory, HISTORY_INTERVAL)
    }

    refreshStatuses = requestStatuses
    onCleanup(() => {
      controller.abort()
      clearTimeout(historyTimer)
      clearTimeout(statusTimer)
      refreshStatuses = undefined
    })
    void scanHistory()
  }, { immediate: true, flush: 'sync' })

  return { rows, loading, historyError, remember }
}
