# Bounded Context Modules

The seven bounded contexts (`auth`, `accounts`, `risk`, `transfers`, `payments`, `admin`, `outbox`) live here. Layering, the only legal cross-context imports (ports and domain events), and schema ownership are defined in [Rule 01](../../../../../.agents/rules/01-monorepo-and-ddd.md) and [ADR 0003](../../../../../docs/adr/0003-database-roles-and-schema-isolation.md), and enforced by `.dependency-cruiser.mjs`.
