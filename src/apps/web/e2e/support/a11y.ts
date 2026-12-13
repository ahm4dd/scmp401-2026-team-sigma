import { createRequire } from 'node:module'

import { expect } from '@playwright/test'

import type { Locator } from '@playwright/test'
import type { AxeResults, RunOptions } from 'axe-core'

/** The catalogued axe-core build (a web devDependency), injected into the page under test. */
const AXE_SCRIPT = createRequire(import.meta.url).resolve('axe-core/axe.min.js')

/** WCAG 2.1 A and AA, the Rule 04 accessibility baseline. */
const WCAG_21_AA: RunOptions = {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
}

interface AxeWindow {
  readonly axe?: { run(context: Element, options: RunOptions): Promise<AxeResults> }
}

/**
 * Rule 08 accessibility check for the browser tier: runs axe-core against one opened dialog or
 * form (`surface`) once its open transitions have finished, and fails on any WCAG 2.1 A/AA
 * violation, listing the rule id, impact and target selectors of each.
 */
export async function expectNoA11yViolations(surface: Locator, label: string): Promise<void> {
  await expect(surface).toBeVisible()
  // Let fade/scale transitions settle so contrast is measured on the final colours. Infinite
  // animations (spinners, skeleton pulses) never finish and are skipped.
  await surface.evaluate(async (element) => {
    const finite = element
      .getAnimations({ subtree: true })
      .filter(({ effect }) => effect?.getComputedTiming().iterations !== Infinity)
    await Promise.all(finite.map(({ finished }) => finished))
  })

  const page = surface.page()
  const injected = await page.evaluate(() => (window as AxeWindow).axe !== undefined)
  if (!injected) {
    await page.addScriptTag({ path: AXE_SCRIPT })
  }

  const violations = await surface.evaluate(async (element, options) => {
    const { axe } = window as AxeWindow
    if (axe === undefined) {
      throw new Error('axe-core was not injected.')
    }
    const results = await axe.run(element, options)
    return results.violations.map(({ id, impact, nodes }) => ({
      id,
      impact: impact ?? 'unknown',
      targets: nodes.map(({ target }) => target.join(' ')),
    }))
  }, WCAG_21_AA)

  const report = violations
    .map(({ id, impact, targets }) => `${id} (${impact}): ${targets.join(', ')}`)
    .join('\n')
  expect(violations, `axe WCAG 2.1 AA violations in ${label}:\n${report}`).toStrictEqual([])
}
