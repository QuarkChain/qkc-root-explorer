export async function fetchShardJson(path: string, signal: AbortSignal, body?: object) {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new Error('Shard data unavailable')
  return response.json()
}
