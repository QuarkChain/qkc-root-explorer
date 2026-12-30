import assert from 'node:assert/strict'
import test from 'node:test'
import { difficulty, discountedDifficulty, interval } from '../src/lib/overview.ts'
import { timestamp } from '../src/lib/format.ts'

test('QKC difficulty and block intervals preserve integer precision', () => {
  assert.equal(difficulty('0x4610'), '17.936 k')
  assert.equal(difficulty('129215000000'), '129.215 G')
  assert.equal(difficulty('2345678'), '2.346 M')
  assert.equal(discountedDifficulty(17936n, 20), 896n)
  assert.equal(discountedDifficulty(7n, 20), 1n)
  assert.equal(interval('0x20', '0x1a'), '6 sec')
  assert.equal(interval('0x20'), '—')
})

test('timestamps use UTC throughout the year', () => {
  assert.equal(timestamp('0'), '1970-01-01 00:00:00 UTC')
  assert.equal(timestamp(String(Date.UTC(2026, 0, 1) / 1000)), '2026-01-01 00:00:00 UTC')
  assert.equal(timestamp(String(Date.UTC(2026, 6, 1) / 1000)), '2026-07-01 00:00:00 UTC')
})
