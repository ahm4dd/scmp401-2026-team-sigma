# 01. Architecture & Directory Structure Specification
**Pattern:** Simplified NestJS Modular Monolith + Hexagonal Architecture (Ports & Adapters)

This specification adapts enterprise NestJS clean-architecture boilerplates (e.g., `domain / application / infrastructure / presentation` separation) into a lean structure optimized for a 6-engineer banking team without excessive boilerplate.

---

## 1. Repository Root Layout

```text
scmp401-2026-team-sigma/
├── AGENTS.md                           # Master AI Constitution & Router
├── CLAUDE.md                           # Points directly to AGENTS.md
├── README.md                           # 2-step runbook & demo credentials
├── docker-compose.yml                  # PostgreSQL 16 + Redis 7 (optional)
├── .env.example                        # Required env vars (never commit .env)
├── /docs/
│   ├── software_requirements_specification.md
│   ├── sprint_3_plan.md
│   ├── /architecture/                  # Milestone 2 Architecture & 3 diagrams
│   ├── /standards/                     # Directional engineering specs (01..04)
│   ├── /ui-ux/                         # IA map, 4 flows, wireframes, openapi.yaml
│   └── /database/                      # ERDs (Conceptual/Logical/Physical), DDL, ACID SQL
├── /src/
│   ├── /backend/                       # NestJS Modular Monolith API
│   └── /frontend/                      # React + Vite + Tailwind SPA
└── /tests/                             # Cross-cutting E2E & RTM Jest suites