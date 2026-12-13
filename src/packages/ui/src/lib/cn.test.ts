import { describe, expect, it } from 'vitest'

import { cn } from './cn.js'

// Every --text-* font-size token in src/styles/globals.css.
const THEME_FONT_SIZES = [
  'display-balance',
  'balance-card',
  'headline-lg',
  'headline-md',
  'title-md',
  'body-lg',
  'body-md',
  'body-sm',
  'label-lg',
  'label-sm',
  'mono-otp',
  'mono-md',
  'mono-sm',
] as const

describe('cn', () => {
  it.each(THEME_FONT_SIZES)('keeps the text colour when merged with text-%s', (size) => {
    expect(cn('bg-primary text-on-primary', `px-5 text-${size}`)).toBe(
      `bg-primary text-on-primary px-5 text-${size}`,
    )
    expect(cn(`text-${size}`, 'text-on-error')).toBe(`text-${size} text-on-error`)
  })

  it('lets a later theme font size override an earlier one', () => {
    expect(cn('text-label-sm', 'text-label-lg')).toBe('text-label-lg')
  })

  it('still lets a later text colour override an earlier one', () => {
    expect(cn('text-on-surface', 'text-on-primary')).toBe('text-on-primary')
  })
})
