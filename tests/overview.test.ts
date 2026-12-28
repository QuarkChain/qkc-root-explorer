import assert from 'node:assert/strict'
import test from 'node:test'
import { difficulty, interval, localTime } from '../src/lib/overview.ts'

test('QKC difficulty and block intervals preserve integer precision', () => {
  assert.equal(difficulty('0x4610'), '17,936')
  assert.equal(difficulty('129215000000'), '129.215 G')
  assert.equal(interval('0x20', '0x1a'), '6 sec')
  assert.equal(interval('0x20'), '—')
})

test('Pacific timestamps follow daylight saving time', () => {
  assert.equal(localTime('0'), '1969-12-31 16:00:00 PST')
  assert.equal(localTime(String(Date.UTC(2026, 6, 1) / 1000)), '2026-06-30 17:00:00 PDT')
})
