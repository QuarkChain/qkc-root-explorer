import { computed, shallowRef, watch, type Ref } from 'vue'
import { qkcAmount } from '../lib/format.ts'
import { shardBalance, shardGasPrice } from '../lib/overview.ts'
import { destinationFeeAtGasPrice } from '../lib/transfer.ts'

type ReadAmount = (signal: AbortSignal) => Promise<bigint>

// undefined while loading, null when unavailable. Changing the request cancels old reads.
function useAmountQuery(request: () => ReadAmount | undefined, interval?: number) {
  const value = shallowRef<bigint | null>()
  let refresh = () => {}
  watch(request, (read, _previous, onCleanup) => {
    value.value = read ? undefined : null
    if (!read) return
    let controller: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      clearTimeout(timer)
      controller?.abort()
      const current = new AbortController()
      controller = current
      const result = await read(current.signal).catch(() => null)
      if (current.signal.aborted) return
      value.value = result
      if (interval) timer = setTimeout(load, interval)
    }
    refresh = load
    onCleanup(() => {
      controller?.abort()
      clearTimeout(timer)
      refresh = () => {}
    })
    void load()
  }, { immediate: true, flush: 'sync' })
  return { value, refresh: () => refresh() }
}

export function useTransferAmounts(account: () => string, source: Ref<string | undefined>) {
  const { value: balance, refresh: refreshBalance } = useAmountQuery(() => {
    const chain = source.value
    const address = account()
    if (chain && address) return signal => shardBalance(chain, address, signal)
  })
  const { value: gasPrice } = useAmountQuery(() => {
    const chain = source.value
    if (chain) return signal => shardGasPrice(chain, signal)
  }, 15_000)
  const balanceLabel = computed(() => {
    const amount = balance.value
    if (!account() || amount === 0n) return '0 QKC'
    if (amount === undefined) return 'Loading…'
    return amount === null ? 'Unavailable' : qkcAmount(amount, 'short')
  })
  const fee = computed(() => {
    const price = gasPrice.value
    return price == null ? price : destinationFeeAtGasPrice(price)
  })
  return { balance, balanceLabel, fee, refreshBalance }
}
