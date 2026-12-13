// @vitest-environment node
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { cruise } from 'dependency-cruiser'
import extractDepcruiseOptions from 'dependency-cruiser/config-utl/extract-depcruise-options'
import extractTSConfig from 'dependency-cruiser/config-utl/extract-ts-config'
import { describe, expect, it } from 'vitest'

import type { ICruiseResult } from 'dependency-cruiser'

// Regression guard for #66: every rule in .dependency-cruiser.mjs must keep
// firing. dependency-fixtures/ mirrors this app's src/ and e2e/ layout and holds one
// deliberate violation per rule (`<rule>[.<variant>].ts`) plus `allowed.*.ts`
// files that must stay clean. It lives outside src/, so lint, typecheck,
// build, and `depcruise src e2e` never see it.
const APP_DIR = fileURLToPath(new URL('..', import.meta.url))
const FIXTURES_DIR = join(APP_DIR, 'dependency-fixtures')
const CONFIG_FILE = join(APP_DIR, '.dependency-cruiser.mjs')
const TS_CONFIG_FILE = join(APP_DIR, 'tsconfig.json')

// The app's own sources and its Playwright journeys (e2e/), as `pnpm deps` cruises them.
const CRUISED_DIRS = ['src', 'e2e'] as const

const fixtures = CRUISED_DIRS.flatMap((dir) =>
  readdirSync(join(FIXTURES_DIR, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => `${dir}/${file.replaceAll('\\', '/')}`),
).toSorted()

const options = await extractDepcruiseOptions(CONFIG_FILE)
const ruleNames = (options.ruleSet?.forbidden ?? []).map(({ name = '' }) => name)

async function cruiseFixtures(): Promise<ICruiseResult> {
  const { output } = await cruise(
    [...CRUISED_DIRS],
    { ...options, baseDir: FIXTURES_DIR, tsConfig: { fileName: TS_CONFIG_FILE } },
    {},
    { tsConfig: extractTSConfig(TS_CONFIG_FILE) },
  )
  if (typeof output === 'string') {
    throw new TypeError('dependency-cruiser returned a formatted report instead of a result.')
  }
  return output
}

function expectedRules(fixture: string): string[] {
  const [rule = ''] = basename(fixture).split('.')
  return rule === 'allowed' ? [] : [rule]
}

const result = await cruiseFixtures()

function violatedRules(fixture: string): string[] {
  const module = result.modules.find(({ source }) => source === fixture)
  if (module === undefined) {
    throw new Error(`${fixture} was not cruised.`)
  }
  const names = [
    ...(module.rules ?? []).map(({ name }) => name),
    ...module.dependencies.flatMap(({ rules = [] }) => rules.map(({ name }) => name)),
  ]
  return [...new Set(names)].toSorted()
}

describe('dependency-cruiser rules (Rule 01, Rule 04)', () => {
  it.each(fixtures)('%s violates exactly the rule it is named after', (fixture) => {
    expect(violatedRules(fixture)).toEqual(expectedRules(fixture))
  })

  it.each(ruleNames)('%s has a violating fixture', (ruleName) => {
    expect(fixtures.some((fixture) => expectedRules(fixture).includes(ruleName))).toBe(true)
  })
})
