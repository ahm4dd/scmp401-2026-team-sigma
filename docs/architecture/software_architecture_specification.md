# SOFTWARE SYSTEM ARCHITECTURE SPECIFICATION
**Project:** Secure Web-Based Banking Application | **Course:** SCMP 401 Software Engineering Studio

| Field | Details |
| :--- | :--- |
| **Team Name:** | Team SIGMA |
| **Document Path:** | `/docs/architecture/software_architecture_specification.md` |
| **Date & Version:** | 2026-12-09 \| Version 1.1 (Milestone 3 implementation alignment) |
| **Document Authors:** | Ahmed Emad & Honyar Bahir (System Architects & Security Leads), Bavin Kawa (Database & Back-End Lead), Lawand Bestoon (UI/UX Developer), Natheer Nihad (Product Owner), Ahmed Adil (ScrumMaster) |
| **Course & Instructor:** | SCMP 401 — Software Engineering Studio \| Dr. Bestoon Hussien |
| **Baseline Reference:** | Milestone 1 SRS v2.1 (`/docs/software_requirements_specification.md`), Chapter 5.1 & Chapter 5.2 |

---

## Revision History

| Version | Date | Description of Changes | Author(s) | Approved By |
| :--- | :--- | :--- | :--- | :--- |
| v0.1 | 2026-11-22 | Pattern evaluation, CAP analysis & Modular Monolith selection | Ahmed Emad, Honyar Bahir | Natheer Nihad (PO) |
| v0.5 | 2026-11-27 | Component breakdown, PostgreSQL schema isolation & Outbox EDA design | Bavin Kawa, Lawand Bestoon | Ahmed Adil (SM) |
| v1.0 | 2026-12-02 | Embedded high-resolution diagrams, Security Architecture & Milestone 2 Release | Team SIGMA | Dr. Bestoon Hussien |
| v1.1 | 2026-12-09 | Implementation-only alignment: Drizzle ORM, Vitest, Vite/React SPA, Turborepo/pnpm. Architecture patterns and requirements unchanged. | Team SIGMA | ScrumMaster / System Architect (pending) |

---

> **Milestone 3 implementation alignment note:** The architectural patterns, boundaries, and decisions in this document are unchanged. The implementation uses **Drizzle ORM** instead of Prisma/TypeORM, **Vitest** instead of Jest, and a **Vite + React 19 SPA** inside a **Turborepo/pnpm** workspace under `/src`. Historic diagrams may retain earlier labels; [`../standards/architecture.md`](../standards/architecture.md) is authoritative for the implementation.
>
> **Implementation decisions recorded after v1.1** (see [`../adr/`](../adr/README.md)): the per-module role names in §4.4 describe logical schema ownership; the physical database roles and append-only grants are defined in [ADR 0003](../adr/0003-database-roles-and-schema-isolation.md). The outbox worker in §2.1 polls PostgreSQL instead of using BullMQ ([ADR 0005](../adr/0005-outbox-worker-and-audit-hash-chain.md)). Version labels in this document (for example PostgreSQL 16 and Redis 7 in §2.2) are superseded by the runtime baseline in [ADR 0008](../adr/0008-runtime-and-dependency-baseline.md) (PostgreSQL 18, Redis 8, NestJS 12, Node.js 26), and API validation uses Zod contracts with Scalar as the documentation UI ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)). No architectural pattern or requirement changed.

---

## 1. Executive Architectural Overview

The Secure Web-Based Banking Application translates the functional, domain, and non-functional requirements of **Milestone 1 SRS v2.1** (`UR-1` through `UR-9`, `DR-1` through `DR-4`, `SR-1.1` through `SR-4.4`) into a clean, layered, production-grade software architecture.

Financial systems require **zero-compromise transactional integrity** (ACID atomicity, fixed-point precision, deadlock-free concurrency, and idempotency) alongside **low operational complexity** suited to a single engineering team. Rather than introducing fragile distributed transactions across network boundaries, the system adopts a **Modular Monolith structured internally with Hexagonal Architecture (Ports & Adapters)**, protected at the perimeter by an **API Gateway / Reverse Proxy**, and extended with a **Transactional Outbox (Lightweight Event-Driven Architecture)** for non-blocking audit logging, notifications, and administrative risk reporting.

---

## 2. Architectural Pattern Selection & Design Rationale (Task 1)

### 2.1 Selected Architecture: Hybrid Model
Team SIGMA implements a **pragmatic Hybrid Architecture** combining four complementary patterns from Chapter 5.1 and Chapter 5.2:

1. **Primary Structural Pattern — Modular Monolith (Pattern #2):**  
   The backend (`NestJS / TypeScript`) runs as a single deployable runtime organized into **5 strictly isolated bounded-context modules** (`Auth & Recovery`, `Accounts & Ledger`, `Risk & Trust Engine`, `Transfers & Payments`, `Admin & Reporting`). Modules communicate exclusively through explicit in-process public interfaces and enforce **schema-level isolation** within a single PostgreSQL server.
2. **Internal Module Pattern — Hexagonal Architecture / Ports & Adapters (Pattern #7):**  
   Inside each module, core financial domain rules (`DECIMAL(19,4)` Banker's Rounding, Trust Score $T$, Expected Loss $EL$, Net Risk-Adjusted Profit $NRP$, overdraft limits) sit in an isolated **Domain Core** with zero framework or database imports. Driving Adapters (REST Controllers) call **Driving Ports** (Use Case interfaces); **Driven Ports** (Repository, Payment Gateway, Notification, Audit interfaces) are implemented by Driven Adapters (PostgreSQL/Drizzle, External Payment Gateway, SMTP/SMS).
3. **Perimeter Pattern — API Gateway / Reverse Proxy:**  
   All browser traffic enters through an **Nginx / Reverse Proxy Gateway** enforcing TLS 1.3 termination, Web Application Firewall (WAF) rules, CORS policy, HTTP security headers, and Redis-backed brute-force rate limiting before touching application code.
4. **Asynchronous Side-Effect Pattern — Lightweight Event-Driven Architecture (Pattern #6) + Logical Read Views (Pattern #9):**  
   Non-critical side effects—immutable audit dispatch (`DR-4`), MFA/lockout alerts (`SR-1.2`), and refreshed **Admin Risk/P&L summaries (`SR-4.2`, `SR-4.3`)**—use a **Transactional Outbox** table processed asynchronously by a lightweight **Redis/BullMQ** worker. Admin reports query dedicated read-optimized SQL views so heavy analytics never lock customer OLTP ledger rows.

---

### 2.2 Non-Functional Mapping to Milestone 1 SRS v2.1

| SRS v2.1 Requirement | Target Metric / Rule | How This Architecture Fulfills It |
| :--- | :--- | :--- |
| **UR-1 / SR-1.1–1.5 (Security & Recovery)** | TLS 1.3, BCrypt-12, MFA, 3-fail lockout, 24h MFA cooldown | Layered defense: TLS 1.3 + rate limiting at API Gateway; BCrypt-12, TOTP MFA, SHA-256 recovery tokens, and Redis JTI revocation inside `Auth & Recovery` module. |
| **UR-2 / SR-2.1, SR-2.4 (Risk & Expected Loss)** | Trust Score $T$, tiered $L_{\max}$, $EL = PD \times EAD \times LGD$, $NRP$ | Pure deterministic domain services inside `Risk & Trust Engine` with zero I/O dependencies—100% unit-testable in Vitest via Hexagonal Ports. |
| **UR-3–UR-7 / SR-3.1–3.5 (ACID & Idempotency)** | Exact `DECIMAL(19,4)`, `SELECT ... FOR UPDATE`, `X-Idempotency-Key`, 0 double-debits | Single ACID PostgreSQL instance executes deterministic row-locked transfers (`SR-3.4`) and double-entry conservation (`DR-2`) locally; Redis + DB unique key guarantees idempotency. |
| **NFR Speed** | $< 1.5\text{s}$ p95 (internal), $< 4.0\text{s}$ p95 (gateway) at 50 concurrent users | In-memory cross-module calls eliminate inter-service HTTP/gRPC serialization latency; Outbox offloads audit/notifications from the request path. |
| **NFR Safety & Resilience** | $5\text{s}$ gateway timeout, Circuit Breaker (5 fails), atomic rollback | `ExternalPaymentGatewayAdapter` wraps outbound HTTP calls in an explicit $5\text{s}$ timeout + Circuit Breaker + compensating `PENDING_SETTLEMENT` hold release. |
| **NFR Availability & DR** | $\ge 99.9\%$ uptime, $\text{RPO} \le 1\text{ min}$, $\text{RTO} \le 15\text{ min}$ | Stateless NestJS containers behind load-balanced API Gateway + Managed PostgreSQL with synchronous standby replica and automated PITR WAL backups. |
| **NFR Maintainability & CI** | $\ge 85\%$ Vitest coverage, clean decoupling | Hexagonal Driven Ports allow mocking PostgreSQL, Payment Gateway, and Notification services in fast in-memory Vitest unit suites. |

---

### 2.3 Architectural Trade-Off Analysis

| Trade-Off Dimension | Design Decision | Benefit Gained | Cost / Trade-Off Accepted |
| :--- | :--- | :--- | :--- |
| **CAP Theorem (CP vs. AP)** | **CP** for Core Ledger & Auth State; **AP** for Outbox Audit/Notifications | Guarantees **strong Consistency** during network/lock contention—never allows negative-balance race conditions or double-spending (`DR-2`). | Under severe DB primary failure, writes pause (`503`) for up to $\text{RTO} \le 15\text{m}$ rather than accepting unverified offline writes. |
| **Shared ACID DB vs. DB-per-Service** | Single PostgreSQL server with **5 isolated schemas** & per-module DB roles | Immediate ACID joins/locks across `accounts` and `ledger` without distributed 2-Phase Commit or Saga compensation complexity (Ch. 5.1 Slide 43). | Modules share vertical database scaling limits; requires CI/architecture linting to forbid cross-schema SQL joins. |
| **In-Process Calls vs. Network RPC** | Modular Monolith in-memory Port calls | Zero network serialization delay between `Transfer` and `Risk` modules, keeping p95 latency well below $1.5\text{s}$. | Modules scale together as one container rather than scaling `Risk` independently of `Auth`. |
| **Security vs. Usability (Ch. 5.1 S.18)** | 15-min sliding JWT + **Step-up MFA only** on transfers $> \$2,500$ & recovery | Strong layered protection without forcing customers to enter OTP codes for simple balance checks (`UC-04`). | Slightly larger session-window risk if a user leaves an unlocked device unattended for $< 15\text{ min}$. |
| **Availability vs. Complexity (Ch. 5.1 S.19)** | Active-Passive PostgreSQL failover + stateless app replicas | Achieves $\ge 99.9\%$ uptime and $\text{RTO} \le 15\text{m}$ without multi-region active-active conflict resolution bugs. | Brief read/write failover pause (seconds to minutes) during automated primary promotion. |

---

### 2.4 Alternative Pattern Critique (Why Other Patterns Were Rejected)

* **Pattern 1 — Pure 2-Tier Monolith (MVC): Rejected.**  
  Standard MVC mixes controllers, business rules, and ORM queries into one layer. In a banking app with complex Trust Score math, idempotency, and external payment rollbacks, tight coupling causes **code entropy** (Ch. 5.1 Slide 6) and makes reaching $\ge 85\%$ isolated Vitest test coverage difficult.
* **Pattern 3 — Full Microservices Architecture: Rejected.**  
  Splitting `Auth`, `Accounts`, `Risk`, `Transfers`, and `Reporting` into 5 independent services with separate databases forces **Saga orchestration** and **eventual consistency** for simple transfers (`Current -> Savings`), increases network hops (threatening `< 1.5s` latency), and imposes heavy DevOps overhead inappropriate for a single 6-member team in 2-week sprints.
* **Pattern 6 & 9 — Pure Event-Driven + Full Dual-DB CQRS (Kafka + Elasticsearch): Rejected.**  
  Treating the primary customer ledger as purely event-driven introduces **eventual consistency lag** between a deposit (`UC-05`) and an immediate balance check (`UC-04`), confusing customers and risking stale overdraft checks. Using PostgreSQL read-only views + a lightweight Outbox delivers reporting separation without distributed synchronization lag.
* **Patterns 4, 5, 10–12 (BFF, Micro Frontends, AI/Microkernel): Rejected.**  
  The project has a single responsive web UI (no native mobile/IoT fleet needing separate BFFs or Micro Frontends), no third-party LLM prompts requiring Zero Token proxies, and fixed banking compliance workflows not suited to runtime plugin ecosystems.

---

## 3. Architectural Modeling & Component Specifications (Task 2)

All editable `.drawio` source files and exported high-resolution `.png` diagrams are version-controlled under `/docs/architecture/`.

### 3.1 High-Level Architectural Block Diagram

![Figure 3.1: High-Level Architectural Block Diagram](./fig_1_high_level_block.png)  
*Editable Source: [`fig_1_high_level_block.drawio`](./fig_1_high_level_block.drawio)*

#### Layer & Boundary Responsibilities
* **Zone 1 — Public / Untrusted Client Layer:** React/TypeScript Customer SPA and Admin/Staff Console performing client-side input validation and WCAG 2.1 AA rendering. Zero sensitive tokens are stored in `localStorage` (`HttpOnly; Secure; SameSite=Strict` cookies only).
* **Zone 2 — DMZ / Edge Firewall Perimeter:** Nginx API Gateway terminates TLS 1.3, enforces WAF inspection (SQLi/XSS), throttles `/auth/*` endpoints via Redis token buckets, and routes clean requests into the private Application VPC.
* **Zone 3 — Private Application VPC (Trusted Backend):** Stateless containerized NestJS Modular Monolith running the Security Proxy Pipeline, 5 bounded-context modules, and the Transactional Outbox Worker. Zero direct DB access from Client or DMZ.
* **Zone 4 — Restricted Data VPC & External Partner Systems:** PostgreSQL 16 (5 isolated schemas + synchronous standby replica) and Redis 7 are accessible *only* from the Application VPC on private ports (`5432`, `6379`). External Payment Gateway and Notification Service calls traverse TLS 1.3 with strict timeouts.

---

### 3.2 Component & Interface Breakdown Diagram

![Figure 3.2: Component & Interface Breakdown Diagram](./fig_2_component_breakdown.png)  
*Editable Source: [`fig_2_component_breakdown.drawio`](./fig_2_component_breakdown.drawio)*

Each module exposes a **Driving Port** (interface consumed by Controllers or sibling modules) and depends only on **Driven Ports** (interfaces implemented by infrastructure adapters):

| Module (Bounded Context) | Driving Port (Public API) | Internal Domain Responsibilities | Driven Ports & Data Ownership |
| :--- | :--- | :--- | :--- |
| **1. Auth & Recovery** | `IAuthUseCase`, `IRecoveryUseCase` | Login, BCrypt-12 verification, TOTP MFA, 3-fail 15m lockout (`SR-1.2`), SHA-256 reset tokens (`SR-1.3`), MFA backup recovery + 24h $\$200$ cooldown (`SR-1.4`), RBAC claims. | `ICredentialRepo` (`auth_schema`), `ISessionCachePort` (Redis), `INotificationPort`. |
| **2. Risk & Trust Engine** | `IRiskEvaluationPort` | Computes Trust Score $T$ (`SR-2.1`), maps Risk Tiers (`Low/Med/High/Critical`), enforces overdraft eligibility, computes $EL = PD \times EAD \times LGD$ and $NRP = GP - EL$ (`SR-2.4`), flags negative-$NRP$ & AML $\ge \$10k$. | `IRiskProfileRepo` (`risk_schema`), `ILedgerReadPort` (read-only interface). |
| **3. Accounts & Ledger** | `IAccountUseCase`, `ILedgerPort` | Current/Savings creation (`UC-02`), `DECIMAL(19,4)` Banker's Rounding (`DR-1`), `B_min = $100` & dynamic `L_max` checks, monthly interest (`I = B * r/12`), double-entry ledger (`DR-2`), idempotency guard. | `IAccountLedgerRepo` (`accounts_schema`, `ledger_schema` via `SELECT ... FOR UPDATE`), `IIdempotencyPort`, `IOutboxPort`. |
| **4. Transfers & Payments** | `ITransferUseCase`, `IPaymentUseCase` | Deadlock-free ordered multi-account locking (`SR-3.4`), step-up MFA $> \$2,500$, `PENDING_SETTLEMENT` hold lifecycle, `5s` timeout + Circuit Breaker + compensating rollback (`SR-3.5`). | `ILedgerPort` (in-process), `IRiskEvaluationPort`, `IPaymentGatewayPort` (External REST). |
| **5. Admin & Reporting** | `IAdminReportingUseCase` | RBAC-gated (`BANK_STAFF`, `ADMIN_AUDITOR`) financial summaries (`SR-4.2`), Risk/P&L exposure reports (`SR-4.3`), signed CSV/PDF export, Account Freeze/Unfreeze (`SR-4.4`, `SR-1.5`). | `IReportingQueryPort` (read-only SQL views), `IAuditReadPort` (`audit_schema`), `IAccountAdminPort`. |
| **6. Outbox & Audit Dispatcher** | `IOutboxPort` (Internal Queue) | Polls `outbox_events` committed inside ACID transactions; dispatches tamper-evident SHA-256 chained logs to `audit_schema` (`DR-4`) and triggers `Notification Service`. | `IOutboxRepo`, `IAuditAppendPort` (`INSERT`-only DB role), `INotificationPort`. |

---

### 3.3 End-to-End Atomic Transaction Sequence Flow

![Figure 3.3: End-to-End Atomic Transaction Sequence Flow](./fig_3_sequence_atomic_tx.png)  
*Editable Source: [`fig_3_sequence_atomic_tx.drawio`](./fig_3_sequence_atomic_tx.drawio)*

To demonstrate ACID guarantees, concurrency safety, and rollback behavior, Figure 3.3 models **`UC-06: Atomic Fund Transfer` (`SR-3.4`)**:

1. **Ingress & Perimeter Check (Steps 1–3):** Client sends `POST /api/v1/transfers` over TLS 1.3 with `HttpOnly` JWT and `X-Idempotency-Key`. The API Gateway enforces rate limits and WAF rules; the Auth Proxy validates the JWT, checks the Redis JTI revocation list, and verifies step-up MFA if $M > \$2,500$.
2. **Idempotency & Preconditions (Step 4):** The `Transfer Orchestrator` checks the `24h` Idempotency Cache (returning the cached `200 OK` receipt immediately on network retry) and verifies `Source != Dest`, positive `DECIMAL(19,4)` amount, and `24h` MFA-reset cooldown ($\le \$200$).
3. **Deadlock-Free Pessimistic Locking (Steps 5–7):** Inside a PostgreSQL ACID transaction, the `Risk & Ledger Engine` executes `SELECT ... FOR UPDATE` in **deterministic ascending Account ID order**, eliminating circular deadlocks.
4. **Error Rollback Branch (`alt`, Steps 8a–8c):** If funds, overdraft limit $L_{\max}$, savings floor $B_{\min}$, or daily caps ($\le \$5,000$) are breached—or on lock conflict—PostgreSQL executes `ROLLBACK` (`0` partial mutations), records the failed attempt via the audit logger, and returns `422 ERR_INSUFFICIENT_FUNDS`.
5. **ACID Commit & Outbox Dispatch (`else` + `async`, Steps 9a–11):** When valid, the engine executes zero-sum double-entry updates (`-M` Source, `+M` Dest), inserts the idempotency key and `outbox_events` record **in the same transaction**, and runs `COMMIT`. Post-commit, the Outbox Worker appends a SHA-256 hash-chained log into `audit_schema` and dispatches notifications/AML flags ($\ge \$10,000$) asynchronously.

*(External Payment Note for `UC-07` / `SR-3.5`: Payment transactions first commit a `PENDING_SETTLEMENT` hold, call the External Payment Gateway with a $5\text{s}$ timeout and Circuit Breaker, and execute an atomic compensating release if the gateway declines or times out.)*

---

## 4. Security Architecture & Quality Attribute Analysis (Task 3)

Drawing on **Chapter 5.1 (Table 4.3 & Fig. 4.5 — Defense-in-Depth)**, security is distributed across five independent layers so compromising any single layer cannot expose customer funds or ledgers:

### 4.1 Authentication & Session Security
* **Password Storage:** Passwords are salted and hashed using **BCrypt (cost factor $12$)** (`SR-1.1`). Plaintext passwords never enter application logs or error payloads.
* **Multi-Factor Authentication (MFA):** Every login requires a time-based 6-digit TOTP (`30s` window). High-risk actions (transfers $> \$2,500$, password/MFA reset) enforce **step-up MFA**.
* **Session Tokens & Revocation:** Stateless signed JWTs (`15-minute` idle expiration) stored in `HttpOnly; Secure; SameSite=Strict` cookies prevent XSS token theft. A Redis **JTI revocation list** enables instant session invalidation on logout, password reset (`SR-1.3`), or administrative freeze (`SR-4.4`).
* **Brute-Force & Recovery Hardening:** Redis sliding counters lock accounts after `3` failures in `5 minutes` (`15-minute` lock). Password reset tokens are 256-bit random values stored as SHA-256 hashes (`15-minute` single-use TTL); MFA recovery enforces a **24-hour $\$200/\text{day}$ outbound cap** (`SR-1.4`).

### 4.2 Transport & At-Rest Encryption
* **In-Transit:** **TLS 1.3** enforced at the API Gateway with HSTS (`max-age=31536000; includeSubDomains`) and Perfect Forward Secrecy. Outbound calls to `External Payment Gateway` and `Notification Service` enforce TLS 1.3 + signed credentials.
* **At-Rest:** Sensitive PII fields (KYC IDs, MFA TOTP secrets, hashed backup codes) are encrypted at the application layer using **AES-256-GCM** prior to PostgreSQL persistence; database volumes and automated WAL backups use **AES-256** storage encryption.

### 4.3 API Gateway & Perimeter Defense
* **Rate Limiting:** Redis-backed sliding-window throttles (`5 req/min` per IP/User on `/auth/login` and `/auth/recover`; `100 req/min` on authenticated banking endpoints).
* **WAF & Input Validation:** Reverse-proxy WAF blocks SQL Injection, XSS, and path-traversal signatures. Inside NestJS, strict DTO validation pipes (`whitelist: true, forbidNonWhitelisted: true`) reject unexpected fields, while parameterized ORM queries eliminate SQL injection.
* **CORS & Headers:** Strict origin allowlist (`https://bank.sigma.local`), `Content-Security-Policy`, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`.

### 4.4 Database Access Isolation & RBAC
* **Least-Privilege DB Roles:** Each bounded-context module connects using a schema-scoped PostgreSQL role:
  * `role_auth` $\rightarrow$ `auth_schema` only (cannot query account balances).
  * `role_ledger` $\rightarrow$ `accounts_schema` + `ledger_schema` (`SELECT, INSERT, UPDATE` on balances; `INSERT`-only on `ledger_entries`—ledger rows are never updated or deleted).
  * `role_risk` $\rightarrow$ `risk_schema` (computes Trust Score $T$, $EL$, and $NRP$).
  * `role_reporting` $\rightarrow$ `SELECT`-only access on read-only reporting views (`SR-4.2`, `SR-4.3`).
  * `role_audit_writer` $\rightarrow$ `INSERT, SELECT` only on `audit_schema` (`REVOKE UPDATE, DELETE, TRUNCATE` enforced at DB engine level).
* **Application RBAC:** NestJS Guards enforce `CUSTOMER`, `BANK_STAFF`, and `ADMIN_AUDITOR` role claims per route (`SR-4.1`), returning `ERR_FORBIDDEN_ROLE` (`403`) and logging unauthorized attempts.

### 4.5 Immutable Audit Logging
Every monetary transaction, failed withdrawal/transfer, login lockout, credential reset, AML flag ($\ge \$10,000$), and admin freeze is persisted to `outbox_events` inside the originating ACID transaction and flushed by the Outbox Worker into `audit_schema`. Each audit entry records `{event_id, utc_timestamp, actor_id, role, account_id, action, amount, outcome, prev_hash, entry_hash}` using **SHA-256 hash chaining** so any post-hoc tampering in storage is mathematically detectable (`DR-4`).

### 4.6 Quality Attribute Summary (Latency, Availability, Maintainability)
* **Latency (`< 1.5s`):** Single-process module invocation + indexed B-tree lookups on `account_id` + non-blocking Outbox audit dispatch keep p95 response times well within `< 1.5s` under 50 concurrent users.
* **Resilience & Failure Recovery:** Circuit Breaker protects the backend from `External Payment Gateway` outages; Transactional Outbox guarantees zero lost audit/notification messages across crashes; PostgreSQL streaming replication + WAL archiving ensure $\text{RPO} \le 1\text{ min}$ and $\text{RTO} \le 15\text{ min}$.
* **Maintainability & Evolution:** Hexagonal Ports allow swapping PostgreSQL adapters, notification providers, or extracting a high-load module (e.g., `Risk & Trust Engine`) into an independent microservice in future sprints without rewriting domain rules.

---

## 5. GitHub Repository Layout & Artifact Inventory (Task 4)

```text
scmp401-2026-team-sigma/
├── /docs/
│   ├── software_requirements_specification.md        # Milestone 1 SRS v2.1
│   ├── secure_banking_usecase_diagram.png
│   └── /architecture/
│       ├── software_architecture_specification.md    # This Milestone 2 Spec
│       ├── fig_1_high_level_block.drawio             # Editable Draw.io Source
│       ├── fig_1_high_level_block.png                # High-Res Exported PNG
│       ├── fig_2_component_breakdown.drawio          # Editable Draw.io Source
│       ├── fig_2_component_breakdown.png             # High-Res Exported PNG
│       ├── fig_3_sequence_atomic_tx.drawio           # Editable Draw.io Source
│       └── fig_3_sequence_atomic_tx.png              # High-Res Exported PNG
└── /src/                                             # NestJS Modular Monolith (Phase 3)
