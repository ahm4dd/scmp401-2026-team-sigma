# 05. Multi-Agent Steering & Workflow Playbook

This playbook governs how **IDE Coding Agents** (Claude Code, Cursor, Copilot, Gemini CLI) and **Web AI Agents** (Google Stitch, Claude.ai, ChatGPT, Gemini Web) operate on `scmp401-2026-team-sigma`.

---

## 1. The Golden Rule of Agent Steering: "Plan → Reference → Diff → Verify"
Never let an agent generate code from memory. Every task MUST follow 4 gates:
1. **Read Context:** Agent reads `/AGENTS.md`, target SRS section, `openapi.yaml` route, and `/docs/reference/`.
2. **Output File Plan First:** Before creating/editing files, ask the agent to list exact file paths it will touch and confirm none belong to another teammate's branch.
3. **Strict Boundary Diff:** Implement ONLY the assigned GitHub Issue (`S3-xx`) inside its module folder.
4. **Local Verification:** Run `npm run lint`, `npm run build`, and `npm test` before staging any commit.

---

## 2. IDE / CLI Agent Workflow (Claude Code, Cursor, Gemini CLI)

Always start your session with this exact **Session Primer Prompt**:
> *"Read `/AGENTS.md` and `/docs/standards/01_architecture_and_folder_structure.md` through `04_git_workflow_and_commits.md`. Inspect `/docs/reference/backend/` as our exact coding template. I am working ONLY on GitHub Issue `[S3-XX]` on branch `feature/...`. List the exact files you plan to create/modify and wait for my approval before writing code."*

### Mechanical Guardrail: ESLint Hexagonal Boundary Enforcement
Include this rule in `/src/backend/.eslintrc.js` so `npm run lint` automatically fails if any AI agent tries to import NestJS or TypeORM inside `domain/`:
```javascript
overrides: [
  {
    files: ['src/modules/**/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: ['@nestjs/*', 'typeorm', 'express', 'axios', '../../infrastructure/*'],
        },
      ],
    },
  },
],