export const integer = (value: string | bigint): string => BigInt(value).toLocaleString('en-US')

export function qkcAmount(raw: string): string {
  const units = BigInt(raw)
  const scale = 10n ** 18n
  const whole = integer(units / scale)
  const fraction = (units % scale).toString().padStart(18, '0').replace(/0+$/, '')
  return `${whole}${fraction ? '.' + fraction : ''} QKC`
}

export const shortHash = (value: string, visibleDigits = 8): string =>
  `${value.slice(0, 2 + visibleDigits)}…${value.slice(-visibleDigits)}`

export function timestamp(value: string): string {
  const seconds = BigInt(value)
  // JavaScript dates are limited to 100 million days from the Unix epoch.
  if (seconds > 8640000000000n) return `${seconds} (Unix seconds)`
  return new Date(Number(seconds) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')
}

export function age(value: string): string {
  const seconds = Math.floor(Date.now() / 1000) - Number(BigInt(value))
  if (seconds < 0) return 'In the future'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}
