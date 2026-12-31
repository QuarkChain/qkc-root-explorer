import type { Transfer } from '../components/TransferHistory.vue'

export function transferPerspective(transfer: Pick<Transfer, 'from' | 'to' | 'source' | 'destination'>, account: string) {
  const address = account.toLowerCase()
  const sender = transfer.from.toLowerCase() === address
  const recipient = transfer.to.toLowerCase() === address
  if (sender && recipient) {
    return { direction: 'self', label: 'SELF', counterpartyLabel: 'Your address', counterparty: transfer.to, counterpartyChain: transfer.destination } as const
  }
  return sender
    ? { direction: 'outgoing', label: 'OUT', counterpartyLabel: 'To', counterparty: transfer.to, counterpartyChain: transfer.destination } as const
    : { direction: 'incoming', label: 'IN', counterpartyLabel: 'From', counterparty: transfer.from, counterpartyChain: transfer.source } as const
}

export function shardAddressUrl(shards: readonly { chainId: string; explorerUrl: string }[], chain: string, address: string) {
  const shard = shards.find(shard => shard.chainId === chain)
  return shard ? shard.explorerUrl + '/address/' + address : undefined
}
