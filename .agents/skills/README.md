# Shared Agent Skills

Put each skill in its own folder: `.agents/skills/<skill-name>/SKILL.md`.

Codex, Gemini CLI and OpenCode read this folder natively. Claude Code reads only `.claude/skills/`, so `pnpm agents:sync` copies every skill there. Never edit `.claude/skills/` by hand; `pnpm agents:check` fails in CI when the copy differs.

See [ADR 0010](../../docs/adr/0010-tool-neutral-agent-instructions.md).
