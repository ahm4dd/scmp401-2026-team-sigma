# 0010 — Tool-Neutral Agent Instructions

- **Status:** Accepted
- **Date:** 2026-12-10
- **Deciders:** ScrumMaster, System Architects
- **Requirements:** none (engineering process); Rule 00 "AI-Assisted Work", Rule 07 change control

## Context

The team uses four AI coding agents: Claude Code, OpenAI Codex, Gemini CLI, and OpenCode. The agent rules lived in `.claude/rules/`, which only Claude Code loads. The other tools received a routing table in `AGENTS.md` that asked them to open the files themselves, and Gemini CLI does not read `AGENTS.md` by default. The rules a teammate's agent followed therefore depended on which tool they used.

How each tool loads project instructions (official documentation, checked 2026-12-10):

| Tool        | Reads natively                                                 | Can include other files                                      | Skills folder                        |
| :---------- | :------------------------------------------------------------- | :----------------------------------------------------------- | :----------------------------------- |
| Claude Code | `CLAUDE.md`; `AGENTS.md` only when no `CLAUDE.md` exists       | `@path` imports, relative to the importing file, 4 hops      | `.claude/skills/` only               |
| Codex       | `AGENTS.override.md` or `AGENTS.md`, root to working directory | No; combined size capped at 32 KiB (`project_doc_max_bytes`) | `.agents/skills/`                    |
| Gemini CLI  | `GEMINI.md`; other names through `context.fileName`            | `@./path` imports, 5 levels                                  | `.gemini/skills/`, `.agents/skills/` |
| OpenCode    | `AGENTS.md` (falls back to `CLAUDE.md`)                        | `instructions` list in `opencode.json`                       | `.opencode/`, `.claude/`, `.agents/` |

Sources: code.claude.com/docs/en/memory and /skills; learn.chatgpt.com/docs/agent-configuration/agents-md and /build-skills; geminicli.com/docs/cli/gemini-md, /reference/memport and /cli/skills; opencode.ai/docs/rules, /config, /skills and /permissions.

## Options Considered

1. Keep `.claude/rules/` and the routing table. Claude gets path-scoped loading; the other tools depend on the model choosing to open files.
2. Copy the rules into each tool's own format, by hand or with a generator such as `rulesync` or `ruler`.
3. Keep one tool-neutral copy of the rules, point every tool's native entry point at it, generate the pointer files, and fail CI on drift.

## Decision

Option 3.

- **Single source:** `.agents/` holds the rules (`rules/00..08`), shared skills (`skills/<name>/SKILL.md`), and the list of files no agent may read (`ignore`). Rules carry an "Applies to" line instead of Claude-only `paths:` frontmatter.
- **Entry points:** `AGENTS.md` is the constitution for every tool and contains the one list of rule imports (`- @./.agents/rules/NN-….md`).
  - Claude Code: `CLAUDE.md` is the stub `@AGENTS.md` and follows the imports.
  - Gemini CLI: `.gemini/settings.json` sets `context.fileName` to `["AGENTS.md"]` and follows the imports.
  - OpenCode: reads `AGENTS.md`; `opencode.json` `instructions` lists the same rule files.
  - Codex: reads `AGENTS.md`. It has no import feature, so `AGENTS.md` requires it to open every listed file before any change.
- **Secrets:** `.agents/ignore` generates Claude's `permissions.deny` `Read(...)` rules, OpenCode's read-deny `permissions`, and `.geminiignore`. Codex's file-deny permissions are beta and load only for trusted projects, so Codex relies on Rule 00 and its sandbox.
- **Generation:** `pnpm agents:sync` (`.github/scripts/agents.mjs`, no dependencies) writes the import block in `AGENTS.md`, `CLAUDE.md`, `.gemini/settings.json`, `.geminiignore`, `opencode.json`, `.claude/settings.json`, and the `.claude/skills/` mirror. A copy, not a symlink, because symlinks break on Windows checkouts.
- **Enforcement:** `pnpm agents:check` runs in the CI `standards` job. It fails when a generated file differs from what `sync` would write, a rule lacks its heading or "Applies to" line, `AGENTS.md` exceeds 32 KiB, or a tool-specific instruction file appears (`GEMINI.md`, `CLAUDE.local.md`, `AGENTS.override.md`, nested `AGENTS.md`/`CLAUDE.md`, `.claude/rules/`, `.claude/settings.local.json`).

## Consequences

- Every tool loads the same nine rules. Adding a rule is one new file plus `pnpm agents:sync`; forgetting the sync fails CI.
- Claude Code loses path-scoped loading: all rules (about 62 KB) load at session start for every tool. This is the cost of identical behaviour.
- Codex compliance depends on the model following the "read every rule" instruction; no tool-side include exists today. Revisit when Codex adds imports.
- `rulesync` and `ruler` were rejected: both copy rule text into each tool's format, which is the duplication this decision removes, and `rulesync` has shipped 46 major versions.
- Other tools that read `AGENTS.md` (Copilot, Cursor) get the constitution and the rule list but were not verified.
- Each teammate SHOULD confirm once per tool that all nine rules load (`/memory` in Claude Code, `/memory show` in Gemini CLI, asking OpenCode and Codex to list their loaded rule files).
