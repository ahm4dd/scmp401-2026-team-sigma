#!/usr/bin/env node
// Issue lifecycle helper (Rule 05, ADR 0011). Uses your own `gh` login, which
// needs the `project` scope once: `gh auth refresh -s project`.
//
//   node .github/scripts/issue.mjs check <n>   # who owns it, what status; fails if taken
//   node .github/scripts/issue.mjs start <n>   # claim it: assign you, set In Progress, branch from develop

import { execFileSync } from 'node:child_process'

const PROJECT = { number: 4, owner: 'ahm4dd' }
const STATUS = {
  backlog: 'Backlog',
  done: 'Done',
  inProgress: 'In Progress',
  inReview: 'In Review (PR)',
  ready: 'Ready',
}
const BUSY = new Set([STATUS.inProgress, STATUS.inReview])
const WIP_LIMIT = 1
const BRANCH_RE = /^(feature|fix|docs|test|chore|ci|refactor|perf)\/[a-z0-9]+(-[a-z0-9]+)*$/u

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const gh = (...args) => run('gh', args)
const ghJson = (...args) => JSON.parse(gh(...args))

function fail(message) {
  console.error(`✖ ${message}`)
  process.exit(1)
}

function loadIssue(number) {
  const [owner, name] = gh(
    'repo',
    'view',
    '--json',
    'nameWithOwner',
    '--jq',
    '.nameWithOwner',
  ).split('/')
  const query = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        id number title state url body
        assignees(first: 10) { nodes { login } }
        projectItems(first: 10) {
          nodes {
            id
            project { id number owner { ... on User { login } ... on Organization { login } } }
            status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          }
        }
      }
    }
  }`
  const data = ghJson(
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    '-F',
    `owner=${owner}`,
    '-F',
    `name=${name}`,
    '-F',
    `number=${number}`,
  )
  const issue = data.data.repository.issue
  if (!issue) fail(`Issue #${number} not found.`)
  const item = issue.projectItems.nodes.find(
    (node) => node.project.number === PROJECT.number && node.project.owner.login === PROJECT.owner,
  )
  return {
    ...issue,
    assignees: issue.assignees.nodes.map((node) => node.login),
    item,
    status: item?.status?.name ?? '(not on the board)',
  }
}

function describe(issue) {
  const owners =
    issue.assignees.length > 0 ? issue.assignees.map((login) => `@${login}`).join(', ') : 'nobody'
  console.log(`#${issue.number} ${issue.title}`)
  console.log(`  state: ${issue.state}   status: ${issue.status}   assigned to: ${owners}`)
}

// Problems that block `me` from working on the issue.
function blockers(issue, me) {
  const problems = []
  if (issue.state !== 'OPEN') problems.push('the issue is closed')
  const others = issue.assignees.filter((login) => login !== me)
  if (others.length > 0 && !issue.assignees.includes(me)) {
    problems.push(`it is assigned to ${others.map((login) => `@${login}`).join(', ')}`)
  }
  if (BUSY.has(issue.status) && !issue.assignees.includes(me)) {
    problems.push(`it is already ${issue.status}`)
  }
  return problems
}

function myBusyIssues(me, except) {
  const open = ghJson(
    'issue',
    'list',
    '--assignee',
    me,
    '--state',
    'open',
    '--limit',
    '100',
    '--json',
    'number,title,projectItems',
  )
  return open.filter(
    (issue) =>
      issue.number !== except &&
      issue.projectItems.some((item) => item.title && item.status?.name === STATUS.inProgress),
  )
}

function setStatus(issue, statusName) {
  const fields = ghJson(
    'project',
    'field-list',
    String(PROJECT.number),
    '--owner',
    PROJECT.owner,
    '--format',
    'json',
  )
  const field = fields.fields.find((candidate) => candidate.name === 'Status')
  const option = field?.options?.find((candidate) => candidate.name === statusName)
  if (!option) fail(`The board has no "${statusName}" status option.`)
  const itemId =
    issue.item?.id ??
    ghJson(
      'project',
      'item-add',
      String(PROJECT.number),
      '--owner',
      PROJECT.owner,
      '--url',
      issue.url,
      '--format',
      'json',
    ).id
  const projectId =
    issue.item?.project.id ??
    ghJson('project', 'view', String(PROJECT.number), '--owner', PROJECT.owner, '--format', 'json')
      .id
  gh(
    'project',
    'item-edit',
    '--id',
    itemId,
    '--project-id',
    projectId,
    '--field-id',
    field.id,
    '--single-select-option-id',
    option.id,
  )
}

function branchFor(issue, override) {
  const fromBody = /###\s*Branch name\s*\n+\s*`?([^\s`]+)`?/u.exec(issue.body ?? '')?.[1]
  const branch = override ?? fromBody
  if (!branch || branch === '_No response_')
    fail('The issue has no "Branch name"; pass one: issue:start <n> --branch <type>/<topic>')
  if (!BRANCH_RE.test(branch)) fail(`Branch "${branch}" must match <type>/<kebab-topic> (Rule 05).`)
  return branch
}

function check(number, me, { quiet = false } = {}) {
  const issue = loadIssue(number)
  describe(issue)
  const problems = blockers(issue, me)
  if (problems.length > 0)
    fail(`Do not start #${number}: ${problems.join('; ')}. Ask the owner or the ScrumMaster.`)
  if (quiet) return issue
  if (issue.assignees.includes(me)) console.log(`✔ #${number} is yours.`)
  else console.log(`✔ #${number} is free. Claim it with: pnpm issue:start ${number}`)
  return issue
}

function start(number, me, branchOverride) {
  const issue = check(number, me, { quiet: true })
  if (![STATUS.ready, STATUS.inProgress].includes(issue.status)) {
    console.warn(
      `! #${number} is "${issue.status}", not "${STATUS.ready}". Confirm with the ScrumMaster that it is refined.`,
    )
  }
  const busy = myBusyIssues(me, number)
  if (busy.length >= WIP_LIMIT) {
    fail(
      `You already have ${busy.map((other) => `#${other.number}`).join(', ')} In Progress (limit ${WIP_LIMIT}). Finish it or hand it back first.`,
    )
  }
  const branch = branchFor(issue, branchOverride)

  if (!issue.assignees.includes(me)) gh('issue', 'edit', String(number), '--add-assignee', me)
  if (issue.status !== STATUS.inProgress) setStatus(issue, STATUS.inProgress)
  console.log(`✔ Assigned #${number} to @${me} and set it to ${STATUS.inProgress}.`)

  run('git', ['fetch', '--quiet', 'origin', 'develop'])
  const exists = run('git', ['branch', '--list', branch]) !== ''
  run('git', exists ? ['switch', branch] : ['switch', '--create', branch, 'origin/develop'])
  console.log(`✔ On branch ${branch}${exists ? '' : ' (new, from origin/develop)'}.`)
}

const [command, rawNumber, flag, flagValue] = process.argv.slice(2)
const number = Number(rawNumber)
if (!['check', 'start'].includes(command) || !Number.isInteger(number)) {
  console.error(
    'usage: node .github/scripts/issue.mjs <check|start> <issue-number> [--branch <type>/<topic>]',
  )
  process.exit(2)
}
const me = gh('api', 'user', '--jq', '.login')
if (command === 'check') check(number, me)
else start(number, me, flag === '--branch' ? flagValue : undefined)
