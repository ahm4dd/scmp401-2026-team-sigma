import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useIdempotencyKey } from './use-idempotency-key.js'

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

describe('useIdempotencyKey (ADR 0004, Rule 04)', () => {
  it('generates a UUID v4 lazily on first submit and reuses the identical key across retries', () => {
    const { result } = renderHook(() => useIdempotencyKey('acc1|acc2|250.00'))

    expect(result.current.currentKey).toBeNull()

    let firstKey = ''
    let retryKey = ''
    act(() => {
      firstKey = result.current.getOrCreateKey()
      retryKey = result.current.getOrCreateKey()
    })

    expect(firstKey).toMatch(UUID_V4_PATTERN)
    expect(retryKey).toBe(firstKey)
    expect(result.current.currentKey).toBe(firstKey)
  })

  it('resets when intent inputs change so edited payloads receive a fresh UUID v4', () => {
    const { result, rerender } = renderHook(({ sig }) => useIdempotencyKey(sig), {
      initialProps: { sig: 'acc1|acc2|250.00' },
    })

    let firstKey = ''
    act(() => {
      firstKey = result.current.getOrCreateKey()
    })
    expect(result.current.currentKey).toBe(firstKey)

    rerender({ sig: 'acc1|acc2|300.00' })
    expect(result.current.currentKey).toBeNull()

    let nextKey = ''
    act(() => {
      nextKey = result.current.getOrCreateKey()
    })

    expect(nextKey).toMatch(UUID_V4_PATTERN)
    expect(nextKey).not.toBe(firstKey)
  })

  it('resets explicitly after a settled transaction so a new transaction gets a new UUID', () => {
    const { result } = renderHook(() => useIdempotencyKey('acc1|500.00'))

    let firstKey = ''
    act(() => {
      firstKey = result.current.getOrCreateKey()
    })
    expect(firstKey).toMatch(UUID_V4_PATTERN)

    act(() => {
      result.current.resetKey()
    })
    expect(result.current.currentKey).toBeNull()

    let secondKey = ''
    act(() => {
      secondKey = result.current.getOrCreateKey()
    })
    expect(secondKey).toMatch(UUID_V4_PATTERN)
    expect(secondKey).not.toBe(firstKey)
  })

  it('rotates synchronously when called with a changed overrideSignature before effects flush', () => {
    const { result } = renderHook(() => useIdempotencyKey('acc1|acc2|100.00'))

    let keyA = ''
    let keyB = ''
    act(() => {
      keyA = result.current.getOrCreateKey('acc1|acc2|100.00')
      keyB = result.current.getOrCreateKey('acc1|acc2|200.00')
    })

    expect(keyA).toMatch(UUID_V4_PATTERN)
    expect(keyB).toMatch(UUID_V4_PATTERN)
    expect(keyB).not.toBe(keyA)
  })
})
