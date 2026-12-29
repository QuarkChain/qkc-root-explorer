export const integer = (value: string | bigint): string => BigInt(value).toLocaleString('en-US')

const QKC_SCALE = 10n ** 18n
const QKC_CENT = QKC_SCALE / 100n

function qkcDisplayPlaces(units: bigint): number {
  return units > 0n && units < QKC_CENT ? Math.min(18, 20 - units.toString().length) : 2
}

export function qkcAmount(raw: string | bigint, display: 'exact' | 'short' = 'exact'): string {
  let units = BigInt(raw)
  if (display === 'short') {
    const step = 10n ** BigInt(18 - qkcDisplayPlaces(units))
    units = ((units + step / 2n) / step) * step
  }
  const whole = integer(units / QKC_SCALE)
  const digits = (units % QKC_SCALE).toString().padStart(18, '0')
  const fraction = display === 'short' ? digits.slice(0, qkcDisplayPlaces(units)) : digits.replace(/0+$/, '')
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
