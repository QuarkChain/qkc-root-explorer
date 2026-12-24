import { onScopeDispose, ref, shallowRef, watch, type WatchSource } from 'vue'

export function useRequest<Data>(
  fetcher: (signal: AbortSignal) => Promise<Data>,
  source?: WatchSource<unknown>,
) {
  const data = shallowRef<Data | null>(null)
  const loading = ref(true)
  const error = ref('')
  let controller: AbortController | undefined

  async function reload(): Promise<void> {
    // A superseded request must never update the current view.
    controller?.abort()
    const current = new AbortController()
    controller = current

    loading.value = true
    error.value = ''
    data.value = null
    try {
      const result = await fetcher(current.signal)
      if (!current.signal.aborted) data.value = result
    } catch (cause) {
      if (!current.signal.aborted) {
        error.value = cause instanceof Error ? cause.message : 'Request failed'
      }
    } finally {
      if (!current.signal.aborted) loading.value = false
    }
  }

  if (source) watch(source, reload, { immediate: true })
  else void reload()
  onScopeDispose(() => controller?.abort())

  return { data, loading, error, reload }
}
