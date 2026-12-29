import { isHash } from './root-rpc.ts'
import {
  messageKey, parseTransfer, readSubmission, transactionKey, type BlockPosition, type OutboxMessage, type Receipt, type ShardHistory, type Transfer,
} from './xshard.ts'

export interface TransferRow {
  id: string
  transfer: Transfer
  message?: OutboxMessage
  root?: BlockPosition
  destination?: Receipt
  sourceFailed?: boolean
  checking?: boolean
  updateError?: boolean
}

function isBlock(value: BlockPosition | undefined): value is BlockPosition {
  return !!value && typeof value.height === 'bigint' && typeof value.hash === 'string' && isHash(value.hash)
}

function readCache(key: string): unknown {
  const raw = sessionStorage.getItem(key)
  if (!raw) return undefined
  try {
    return JSON.parse(raw, (field, value: unknown) =>
      (field === 'height' || field === 'logIndex') && typeof value === 'string' && /^\d{1,78}$/.test(value)
        ? BigInt(value) : value)
  } catch {
    return undefined
  }
}

function writeCache(key: string, data: unknown) {
  try {
    const encoded = JSON.stringify(data, (_field, value: unknown) => typeof value === 'bigint' ? value.toString() : value)
    if (encoded !== sessionStorage.getItem(key)) sessionStorage.setItem(key, encoded)
  } catch {
    // A blocked or full browser store must not interrupt on-chain tracking.
  }
}

function isMessage(value: OutboxMessage | undefined): value is OutboxMessage {
  return !!value && isBlock(value.origin) && typeof value.origin.previousRoot === 'string' &&
    isHash(value.origin.previousRoot) && typeof value.logIndex === 'bigint' &&
    typeof value.depositHash === 'string' && isHash(value.depositHash)
}

function parseRow(entry: unknown, account: string, chains: ReadonlySet<string>): TransferRow | undefined {
  if (!entry || typeof entry !== 'object') return
  const { id, transfer: rawTransfer, message, root, destination, sourceFailed, checking, updateError } = entry as Partial<TransferRow>
  const transfer = parseTransfer(rawTransfer, chains)
  if (!transfer || (transfer.from !== account && transfer.to !== account) || typeof id !== 'string') return
  if (message && !isMessage(message)) return
  const event = message ? { ...message, ...transfer } : undefined
  if (id !== transactionKey(transfer) && (!event || id !== messageKey(event))) return
  if (root && (!event || !isBlock(root))) return
  if (destination && (!root || !isBlock(destination.block) || typeof destination.successful !== 'boolean')) return
  return {
    id, transfer, message: event, root, destination,
    sourceFailed: sourceFailed === true, checking: checking === true, updateError: updateError === true,
  }
}

export function saveHistoryRow(key: string, row: TransferRow) {
  writeCache(key + ':row:' + row.id, row)
}

export function removeHistoryRow(key: string, id: string) {
  try { sessionStorage.removeItem(key + ':row:' + id) } catch { /* Storage may be unavailable. */ }
}

export function loadHistoryRows(key: string, account: string, chains: ReadonlySet<string>, since: number) {
  const rows = new Map<string, TransferRow>()
  try {
    const keys = Object.keys(sessionStorage)
    const prefix = key + ':row:'
    for (const stored of keys.filter(name => name.startsWith(prefix))) {
      try {
        const row = parseRow(readCache(stored), account, chains)
        if (row && stored === prefix + row.id && row.transfer.timestamp >= since) rows.set(row.id, row)
        else sessionStorage.removeItem(stored)
      } catch { /* Other records can still be restored. */ }
    }
    // Migrate earlier session snapshots and submitted hashes without replacing newer rows.
    for (const stored of keys.filter(name => name === key || name.startsWith(key + ':submission:')).sort()) {
      const rowsToMigrate: TransferRow[] = []
      if (stored === key) {
        const snapshot = readCache(key)
        if (Array.isArray(snapshot)) {
          for (const entry of snapshot) {
            const row = parseRow(entry, account, chains)
            if (row) rowsToMigrate.push(row)
          }
        }
      } else {
        const transfer = readSubmission(sessionStorage.getItem(stored) ?? '', account, chains)
        if (transfer) rowsToMigrate.push({ id: transactionKey(transfer), transfer })
      }
      let migrated = true
      for (const row of rowsToMigrate) {
        if (row.transfer.timestamp < since) continue
        if (!rows.has(row.id)) {
          rows.set(row.id, row)
          saveHistoryRow(key, row)
        }
        if (!sessionStorage.getItem(prefix + row.id)) migrated = false
      }
      if (migrated) sessionStorage.removeItem(stored)
    }
  } catch { /* On-chain discovery works independently of session storage. */ }
  return rows
}

export function loadShardCheckpoint(key: string, account: string, chain: string, chains: ReadonlySet<string>): ShardHistory | undefined {
  try {
    const data = readCache(key)
    if (!data || typeof data !== 'object') return undefined
    const { tip, since, messages: entries } = data as Partial<ShardHistory>
    if (!isBlock(tip) || typeof since !== 'number' || !Number.isSafeInteger(since) || !Array.isArray(entries)) return undefined
    const messages: OutboxMessage[] = []
    for (const entry of entries) {
      const transfer = parseTransfer(entry, chains)
      if (!isMessage(entry) || !transfer || transfer.source !== chain || entry.origin.height > tip.height ||
          (transfer.to !== account && transfer.from !== account)) return undefined
      messages.push({ ...entry, ...transfer })
    }
    return { tip, since, messages }
  } catch {
    return undefined
  }
}

export function saveShardCheckpoint(key: string, scan: ShardHistory) {
  writeCache(key, { tip: scan.tip, since: scan.since, messages: scan.messages })
}
