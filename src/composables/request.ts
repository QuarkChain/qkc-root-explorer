import { onActivated, onScopeDispose, ref, shallowRef } from 'vue'

const FRESH_MS = 10_000

export function useRequest<Data>(fetcher: (signal: AbortSignal) => Promise<Data>) {
  const data = shallowRef<Data | null>(null)
  const loading = ref(true)
  const error = ref('')
  let controller: AbortController | undefined
  let updatedAt = 0

  async function reload(): Promise<void> {
    if (controller) return
    loading.value = data.value === null
    error.value = ''

    const current = new AbortController()
    const timeout = AbortSignal.timeout(15_000)
    const signal = AbortSignal.any([current.signal, timeout])
    controller = current
    try {
      const result = await fetcher(signal)
      signal.throwIfAborted()
      if (current.signal.aborted) return
      data.value = result
      updatedAt = Date.now()
    } catch (cause) {
      if (!current.signal.aborted) {
        error.value = timeout.aborted ? 'Loading timed out. Please try again.'
          : cause instanceof Error ? cause.message : 'Request failed'
      }
    } finally {
      if (!current.signal.aborted) {
        loading.value = false
        controller = undefined
      }
    }
  }

  void reload()
  onActivated(() => {
    if (!controller && Date.now() - updatedAt >= FRESH_MS) void reload()
  })
  onScopeDispose(() => controller?.abort())

  return { data, loading, error, reload }
}
