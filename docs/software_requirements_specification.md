# SOFTWARE REQUIREMENTS SPECIFICATION (SRS)
**Project:** Secure Web-Based Banking Application | **Course:** SCMP 401 Software Engineering Studio

| Field | Details |
| :--- | :--- |
| **Team Name:** | Team SIGMA |
| **Date & Version:** | 2026-12-11 \| Version 2.1 (Implementation & traceability reconciliation; requirements unchanged) |
| **Document Authors:** | Natheer Nihad (Product Owner), Ahmed Adil (ScrumMaster), Ahmed Emad & Honyar Bahir (System Architects & Security Leads), Lawand Bestoon (UI/UX Developer), Bavin Kawa (Database & Back-End Lead) |
| **Course & Instructor:** | SCMP 401 — Software Engineering Studio \| Dr. Bestoon Hussien |
| **Document Standard:** | Adapted from IEEE 830-1998 & Ian Sommerville Chapter 4 (10th Edition) |

---

## Document Preface & Revision History

This Software Requirements Specification (SRS) defines the functional, domain, non-functional, and detailed system requirements for the Secure Web-Based Banking Application developed by Team SIGMA. It serves as the formal engineering contract between stakeholders, architects, developers, and QA engineers.

| Version | Date | Description of Changes | Author(s) | Approved By |
| :--- | :--- | :--- | :--- | :--- |
| v0.1 | 2026-10-28 | Initial draft of User Requirements & System Scope | Natheer Nihad, Lawand Bestoon | Natheer Nihad (PO) |
| v0.5 | 2026-11-04 | Added System Requirements, Account Logic & NFR Metrics | Ahmed Emad, Bavin Kawa | Ahmed Adil (SM) |
| v1.0 | 2026-11-11 | Phase 1 SRS with Use Case Tables & RTM | Honyar Bahir, Team SIGMA | Natheer Nihad (PO) |
| v2.0 | 2026-11-11 | Added Transfers, Payments, Credential/Account Recovery, Risk/Trust & Loss Model, Admin Reporting, Safety NFRs, Expanded Exception Handling, and Backend Abstraction | Team SIGMA | Dr. Bestoon Hussien |
| v2.1 | 2026-12-09 | Implementation-only alignment: Vitest (replacing Jest), Drizzle ORM, Vite SPA, and Turborepo/pnpm workspace. No requirements, limits, formulas, or RTM coverage changed. | Team SIGMA | ScrumMaster / System Architect (pending) |
| v2.1 (rev. 2) | 2026-12-11 | Documentation-only reconciliation (`#92`): updated §1.2 implementation stack note to cite accepted ADR 0008 (NestJS 12, PostgreSQL 18, Redis 8) and added §7/§8 reconciliation note for Figure 7.1's `UC-10: Freeze / Unfreeze Account` (with ADR 0013). No requirements, limits, formulas, or RTM coverage changed. | Team SIGMA | ScrumMaster / System Architect |

---

## 1. Introduction & System Vision

### 1.1 Purpose of the System
This document specifies the Secure Web-Based Banking Application developed by Team SIGMA. The platform enables verified customers to authenticate securely, manage Current and Savings accounts under risk-aware policies, view real-time balances, execute atomic deposits, withdrawals, peer/internal transfers, and external bill/merchant payments, and recover compromised credentials. It also empowers Authorized Bank Staff and Administrators with risk exposure analytics, loss projections, and compliance reporting.

### 1.2 Scope, Exclusions & Assumptions
* **In-Scope:** Multi-factor authentication; credential & account recovery; dynamic Trust Score & risk evaluation for account creation and overdraft provisioning; Current Accounts (risk-tiered overdrafts up to $L_{\max} = \$500.00$); Savings Accounts (monthly interest & minimum balance floor $B_{\min} = \$100.00$); real-time balance inquiries; atomic deposits, withdrawals, internal/external transfers, and bill/merchant payments; administrative oversight, risk-loss reporting, and immutable audit logging.
* **Explicitly Out-of-Scope:** Physical ATM/POS hardware drivers, physical branch cash-vault logistics, mortgage/loan underwriting, cryptocurrency trading, and SWIFT international wire clearing.
* **Platform & Verification Note:** The Core Banking Backend encapsulates all persistence; no client or UI layer communicates directly with the database. *(Implementation Stack Note: superseded by accepted [ADR 0008](./adr/0008-runtime-and-dependency-baseline.md) — the Milestone 3 workspace uses Node.js 26, NestJS 12, Zod 4, Drizzle ORM, PostgreSQL 18, Redis 8, a Vite 8 + React 19 SPA, and a Turborepo/pnpm 12 monorepo under `/src`, replacing the earlier NestJS 11 / PostgreSQL 16 / Redis 7 draft baseline. Automated verification uses TypeScript/Vitest 5 `.spec.ts` suites, mapped 1:1 to the Milestone 1 RTM test classes. This is an implementation detail; it does not change any requirement.)*

### 1.3 Definitions, Acronyms, and Abbreviations
* **SRS:** Software Requirements Specification.
* **NFR / DR:** Non-Functional Requirement / Domain Requirement.
* **MFA / TOTP:** Multi-Factor Authentication / Time-Based One-Time Password.
* **KYC:** Know Your Customer — identity and income verification prior to account/credit issuance.
* **Trust Score ($T$):** Composite numerical score ($0\text{–}100$) quantifying customer creditworthiness and behavioral reliability.
* **PD / EAD / LGD / EL / NRP:** Probability of Default / Exposure at Default / Loss Given Default / Expected Loss / Net Risk-Adjusted Profit.
* **ACID & Idempotency:** Atomic, Consistent, Isolated, Durable execution combined with idempotency keys ensuring retried requests execute at most once.
* **AES-256 & BCrypt:** Cryptographic standards for data-at-rest encryption (AES-256-GCM) and password hashing (BCrypt, cost factor $12$).

---

## 2. Stakeholders & Reader Perspectives

| Reader Category | Primary Stakeholders | Document Purpose & Focus |
| :--- | :--- | :--- |
| **Client Managers** | Dr. Bestoon Hussien, Course Evaluators | Audits architectural soundness, risk controls, IEEE 830 compliance, and rubric alignment. |
| **System End-Users** | Bank Customers, Authorized Bank Staff, Admins | Validates daily workflows (banking, recovery, reporting) via User Requirements and Use Cases. |
| **System Architects & Developers** | Team SIGMA Engineers | Uses System & Domain Requirements as the exact contract for backend APIs, risk math, and database schemas. |
| **System Test Engineers** | QA Lead & Automated Test Suite (Vitest) | Derives unit, concurrency, failure-injection, and load tests directly from verifiable specs and RTM. |
| **Agile Project Leads** | Product Owner, ScrumMaster | Prioritizes Product Backlog items, manages change impact, and tracks sprint completion. |

---

## 3. User Requirements Definition

User requirements specify high-level services and constraints for end-users. Mandatory requirements use **shall**; desirable enhancements use **should**.

* **UR-1 [Authentication & Access Control]:** The Banking Application **shall** verify customer identity using multi-factor authentication before granting access to account services, and **shall** temporarily lock accounts after repeated failed authentication attempts.
  * *Rationale:* Prevents unauthorized account access and mitigates automated credential-stuffing attacks.
* **UR-2 [Risk-Aware Account Creation & Types]:** The system **shall** evaluate customer identity and risk eligibility before establishing Current Accounts (with risk-tiered overdraft privileges) or Savings Accounts (with monthly interest accrual and minimum balance rules).
  * *Rationale:* Aligns credit exposure with customer trustworthiness while offering distinct transactional and savings products.
* **UR-3 [Balance & Ledger Inquiry]:** Authenticated customers **shall** be able to view real-time balances, effective withdrawal/overdraft limits, current Trust Tier status, and itemized transaction histories across their accounts.
  * *Rationale:* Gives customers accurate financial visibility prior to initiating monetary operations.
* **UR-4 [Monetary Deposit]:** Authenticated customers **shall** be able to deposit positive monetary amounts into an active account with immediate atomic ledger updates and a digital receipt.
  * *Rationale:* Guarantees reliable, auditable crediting of customer funds.
* **UR-5 [Monetary Withdrawal]:** Authenticated customers **shall** be able to withdraw funds from an active account, provided the transaction respects account-specific overdraft limits or minimum balance floors and daily limits.
  * *Rationale:* Enforces liquidity policies and protects customers and the bank from unauthorized over-drafting.
* **UR-6 [Monetary Transfer — *New*]:** Authenticated customers **shall** be able to transfer funds atomically between their own accounts or to another verified recipient account, subject to balance limits, daily transfer caps, and duplicate-submission protection.
  * *Rationale:* Enables core peer-to-peer and self-account money movement without partial debit/credit states.
  * *Enhancement:* The system **should** allow customers to save verified frequent beneficiaries for faster repeat transfers.
* **UR-7 [Bill & Merchant Payment — *New*]:** Authenticated customers **shall** be able to pay registered billers and merchants through an external payment gateway with real-time settlement status, fee transparency, and automatic rollback if settlement fails.
  * *Rationale:* Expands utility from cash holding to everyday commercial and utility payments.
  * *Enhancement:* The system **should** support scheduled recurring bill payments with pre-execution balance alerts.
* **UR-8 [Credential & Account Recovery — *New*]:** Customers **shall** be able to securely recover forgotten passwords, replace lost MFA factors using verified backup/identity procedures, and request reactivation of locked or frozen accounts through controlled workflows.
  * *Rationale:* Ensures legitimate users are not permanently locked out while preventing social-engineering account takeovers.
* **UR-9 [Admin Oversight, Risk Governance & Transaction Reporting — *New*]:** Authorized Bank Staff and Administrators **shall** be able to generate financial, security, and risk-exposure reports—including projected portfolio losses relative to profit—and freeze or unfreeze high-risk accounts.
  * *Rationale:* Provides regulatory compliance visibility, fraud intervention capability, and quantitative financial risk governance.

---

## 4. Domain Requirements

Derived from banking regulations, accounting standards, and operational law rather than user preferences:

* **DR-1 [Fixed-Point Monetary Precision]:** All monetary balances, interest, fees, and transaction amounts **shall** be stored and computed using exact fixed-point decimal arithmetic (`DECIMAL(19,4)` or integer minor units/cents) rounded via Banker’s Rounding (round half to even). IEEE 754 binary floating-point types **shall never** be used for financial calculations.
* **DR-2 [Double-Entry Conservation]:** Every transfer or payment ledger operation **shall** preserve zero-sum conservation across internal debit/credit ledger legs ($\sum \text{Debits} = \sum \text{Credits}$).
* **DR-3 [KYC & AML Compliance]:** No Current Account with overdraft privileges **shall** be activated without verified KYC identity documentation, and any single transaction $\ge \$10,000.00$ **shall** automatically generate a regulatory Anti-Money Laundering (AML) audit flag.
* **DR-4 [Regulatory Audit Retention]:** Immutable financial and security audit records **shall** be retained in tamper-evident append-only storage for a minimum of $7\text{ years}$.

---

## 5. Detailed System Requirements Specification

### 5.1 Authentication, Session & Recovery Processes
* **SR-1.1 [Credential Hashing & MFA Verification]:** Upon login, the Authentication Server **shall** validate User ID, password (salted and hashed with BCrypt, cost factor $12$), and a time-based 6-digit MFA OTP (`30s` window). On success, it **shall** issue a short-lived signed session token (`15 min` idle TTL).
* **SR-1.2 [Brute-Force Lockout Policy]:** After $3$ consecutive failed password or MFA attempts within $5\text{ minutes}$, the Authentication Server **shall** transition the account auth status to `LOCKED` for $15\text{ minutes}$, reject all login attempts with `ERR_ACCOUNT_LOCKED`, notify the customer via Notification Service, and write an audit record.
* **SR-1.3 [Password Reset & Credential Recovery]:** When a customer initiates credential recovery, the system **shall** issue a single-use cryptographic reset token (256-bit random, SHA-256 hashed in storage, `15-minute` TTL) to the verified secondary channel, require valid MFA or security verification, enforce non-reuse of the last $5$ passwords, and **immediately revoke all active session tokens** upon reset.
* **SR-1.4 [MFA Device Recovery & Cooling-Off Control]:** If a customer loses their primary MFA device, recovery **shall** require either (a) a one-time hashed 10-character backup recovery code OR (b) Authorized Bank Staff KYC re-verification. Following an MFA reset, high-risk outbound transfers and payments **shall** be capped at $\$200.00/\text{day}$ for a $24\text{-hour}$ security cooling-off period (`ERR_RECOVERY_COOLDOWN_LIMIT`).
* **SR-1.5 [Account Unlock & Freeze Recovery]:** Time-based `LOCKED` accounts **shall** automatically unlock after $15\text{ minutes}$ (or immediately upon successful staff-verified recovery). Accounts placed in `FROZEN` status due to fraud or default risk **shall only** be restored to `ACTIVE` by an Authorized Bank Staff member after documented compliance clearance and dual-logged audit approval.

### 5.2 Customer Risk Evaluation, Trust Score & Profit/Loss Modeling
* **SR-2.1 [Trust Score Calculation & Risk Tiering]:** During account creation and periodic overdraft reviews, the Core Banking Backend **shall** compute a Customer Trust Score $T \in [0, 100]$:
  $$T = \max\Big(0,\ \min\big(100,\ K_{\text{KYC}} + H_{\text{credit}} + B_{\text{tenure}} - F_{\text{flags}}\big)\Big)$$
  where $K_{\text{KYC}} \in [0, 40]$ (identity & income verification level), $H_{\text{credit}} \in [0, 35]$ (repayment & external credit score tier), $B_{\text{tenure}} \in [0, 25]$ (account age & average balance stability), and $F_{\text{flags}} \ge 0$ (penalties: $-15$ per recent default/chargeback, $-10$ per suspicious security lockout).
  Risk Tiers and Overdraft Limits ($L_{\max}$) are assigned as follows:
  * **Low Risk ($T \ge 75$):** Eligible for Current Account with $L_{\max} = \$500.00$ and Savings Account.
  * **Medium Risk ($50 \le T < 75$):** Eligible for Current Account with capped $L_{\max} = \$200.00$ and Savings Account.
  * **High Risk ($30 \le T < 50$):** Restricted to Savings Account ($L_{\max} = \$0.00$, $B_{\min} = \$100.00$); Current Account overdraft requests **shall** be rejected with `ERR_RISK_THRESHOLD_EXCEEDED`.
  * **Critical / Unverified ($T < 30$):** Automated account creation **shall** be blocked (`ERR_KYC_MANUAL_REVIEW_REQUIRED`) and routed to Authorized Bank Staff.
* **SR-2.2 [Current Account Overdraft Enforcement]:** Any withdrawal, transfer, or payment on an active Current Account **shall** be rejected if $\text{Balance}_{\text{new}} < -L_{\max}$ (where $L_{\max} \in \{200.00, 500.00\}$ per the customer’s Trust Tier).
* **SR-2.3 [Savings Account Interest & Floor]:** On the last calendar day of each month, the Core Banking Backend **shall** credit monthly interest $I = B \times (r / 12)$ (with $r = 2.5\%$ annually and $B$ as the minimum daily balance for the month). Savings Accounts **shall** enforce $B_{\min} = \$100.00$ and $L_{\max} = \$0.00$.
* **SR-2.4 [Expected Loss & Net Risk-Adjusted Profit Engine]:** For portfolio governance and overdraft risk monitoring, the Core Banking Backend **shall** calculate per-customer and aggregate **Expected Loss ($EL$)** and **Net Risk-Adjusted Profit ($NRP$)**:
  $$EL = PD(T) \times EAD \times LGD, \qquad NRP = GP - EL$$
  where:
  * $PD(T)$ = Probability of Default by tier ($2\%$ for Low Risk, $10\%$ for Medium Risk, $25\%$ for High Risk, $50\%$ for Critical).
  * $EAD$ = Exposure at Default (current utilized overdraft $|\min(0, \text{Balance})| + \text{pending unsettled debits}$).
  * $LGD$ = Loss Given Default ($0.75$ for unsecured overdraft exposure).
  * $GP$ = Gross Profit generated by the customer over the evaluation period (overdraft interest/fees + merchant/payment fees + net interest spread on deposits).
  If a customer or risk cohort exhibits $NRP < \$0.00$ for two consecutive billing cycles, the system **shall** automatically suspend overdraft privileges ($L_{\max} \rightarrow \$0.00$) and flag the account in the Admin Risk Report.

### 5.3 Core Transactional Processing & Exception Handling
All mutating financial requests (`SR-3.1` to `SR-3.5`) **shall** execute inside the **Core Banking Backend** using `SERIALIZABLE` / pessimistic row-level locking (`SELECT ... FOR UPDATE`), require a valid `X-Idempotency-Key` UUID (`24h` deduplication window), and check that account status is `ACTIVE` (rejecting `LOCKED`, `FROZEN`, or `CLOSED` accounts with `ERR_ACCOUNT_STATE_INVALID`).

* **SR-3.1 [Atomic Withdrawal Processing]:**
  * **Input:** Account ID, Amount $A > \$0.00$ (max 2 decimal places), Idempotency Key.
  * **Action:** Lock account row; verify daily withdrawal limit ($\le \$2,000.00/\text{day}$) and $(\text{Balance}_{\text{old}} + L_{\max}) \ge A$ (Current) or $(\text{Balance}_{\text{old}} - A) \ge B_{\min}$ (Savings). Deduct $A$, write immutable debit entry, commit.
  * **Exceptions:** $A \le 0$ or invalid precision $\rightarrow$ `ERR_INVALID_AMOUNT`; limit breached $\rightarrow$ `ERR_DAILY_LIMIT_EXCEEDED`; insufficient funds/floor breach $\rightarrow$ rollback & `ERR_INSUFFICIENT_FUNDS`; duplicate idempotency key $\rightarrow$ return cached original response without re-debiting.
* **SR-3.2 [Atomic Deposit Processing]:**
  * **Input:** Account ID, Amount $D > \$0.00$ (max 2 decimal places), Idempotency Key.
  * **Action:** Lock account row; verify $D \le \$50,000.00$ single-deposit ceiling (else flag AML & require staff verification); compute $\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} + D$; append credit ledger entry; commit.
  * **Exceptions:** $D \le 0 \rightarrow$ `ERR_INVALID_DEPOSIT_AMOUNT`; DB write failure $\rightarrow$ full rollback & `ERR_TX_ROLLBACK`.
* **SR-3.3 [Real-Time Balance & Limit Inquiry]:**
  * **Input:** Account ID.
  * **Action:** Backend executes a read-consistent query returning current balance $B$, account type, Trust Tier, effective available funds, and paginated ledger history in $< 1.5\text{s}$.
  * **Exceptions:** Expired/invalid session $\rightarrow$ `ERR_UNAUTHORIZED_ACCESS`; accessing another user’s account $\rightarrow$ `ERR_FORBIDDEN_RESOURCE` + security audit log.
* **SR-3.4 [Atomic Monetary Transfer (*New*)]:**
  * **Preconditions:** Authenticated `ACTIVE` user; Source and Destination accounts `ACTIVE`; valid idempotency key.
  * **Input:** Source Account ID, Destination Account ID, Amount $M > \$0.00$, Reference Note, Idempotency Key.
  * **Action:** Validate $\text{Source} \ne \text{Destination}$; acquire row locks in deterministic sorted Account ID order (preventing deadlocks); verify daily transfer cap ($\le \$5,000.00/\text{day}$; transfers $> \$2,500.00$ require step-up MFA confirmation); verify sufficient funds/floor/overdraft on Source; atomically debit Source ($-M$) and credit Destination ($+M$); append paired double-entry ledger records; commit.
  * **Exceptions:** Self-transfer $\rightarrow$ `ERR_SELF_TRANSFER_NOT_ALLOWED`; missing/frozen destination $\rightarrow$ `ERR_INVALID_DESTINATION_ACCOUNT`; insufficient balance $\rightarrow$ rollback & `ERR_INSUFFICIENT_FUNDS`; lock contention timeout $\rightarrow$ rollback & `ERR_CONCURRENT_TX_CONFLICT`.
* **SR-3.5 [Bill & Merchant Payment (*New*)]:**
  * **Preconditions:** Authenticated `ACTIVE` user; valid registered Biller/Merchant ID; valid idempotency key.
  * **Input:** Source Account ID, Merchant/Biller ID, Invoice Reference, Payment Amount $P > \$0.00$, Idempotency Key.
  * **Action:** Validate merchant registry and balance/overdraft constraints; place an atomic `PENDING_SETTLEMENT` ledger hold on Source for $P + \text{Fee}$; invoke `External Payment Gateway` via TLS 1.3 with a $5\text{-second}$ timeout; on gateway `SETTLED` confirmation, finalize debit and write immutable audit log; on decline or timeout, execute compensating atomic release of hold.
  * **Exceptions:** Unknown/inactive merchant $\rightarrow$ `ERR_INVALID_MERCHANT`; insufficient funds $\rightarrow$ `ERR_INSUFFICIENT_FUNDS`; gateway declines card/bill $\rightarrow$ release hold & `ERR_PAYMENT_DECLINED`; gateway timeout/5xx $\rightarrow$ release hold (or mark `PENDING_RECONCILIATION` with automated status polling) & return `ERR_PAYMENT_GATEWAY_TIMEOUT`.

### 5.4 Administrative Governance & Transaction Reporting (*New*)
* **SR-4.1 [Role-Based Access Control (RBAC)]:** The Backend and Authentication Server **shall** enforce strict separation of privileges across `CUSTOMER`, `BANK_STAFF`, and `ADMIN_AUDITOR` roles. Customers **shall never** access administrative reporting or account-freeze endpoints (`ERR_FORBIDDEN_ROLE`).
* **SR-4.2 [Transaction & Compliance Reporting]:** Administrators **shall** be able to query and export (CSV / PDF with SHA-256 integrity checksum) filtered reports covering:
  1. **Financial Activity Summary:** Total counts and volumes of Deposits, Withdrawals, Transfers, Payments, and Failed/Rolled-Back Transactions by date range.
  2. **Security & Recovery Audit Report:** Brute-force lockouts, password/MFA resets, AML flags ($\ge \$10,000$), and unauthorized access attempts.
* **SR-4.3 [Risk & Profit/Loss Exposure Report]:** Administrators **shall** be able to generate a live Risk Exposure Report grouping customers by Trust Tier (`Low`, `Medium`, `High`, `Critical`), displaying aggregate $EAD$, projected $EL$, $GP$, and $NRP$, and highlighting accounts with negative $NRP$.
* **SR-4.4 [Administrative Account Freeze / Unfreeze]:** Authorized Bank Staff **shall** be able to transition an account between `ACTIVE` and `FROZEN` with a mandatory reason code; every state transition **shall** immediately invalidate active sessions and write an immutable audit entry.

---

## 6. Non-Functional Requirements, Safety & Metrics

| NFR Category | Metric Property | Quantitative & Testable Requirement | Validation Method |
| :--- | :--- | :--- | :--- |
| **Product (Security - Transit)** | Transport Encryption | All client-backend and backend-gateway traffic **shall** enforce TLS 1.3 with HSTS and perfect forward secrecy. | Wireshark / SSL Labs Audit |
| **Product (Security - Storage)** | Cryptography | Sensitive PII and ledger payloads at rest **shall** use AES-256-GCM; passwords **shall** use BCrypt (cost $12$). | Security & DB Unit Tests |
| **Product (Safety - Integrity)** | Fail-Safe & Idempotency | 100% of aborted/crashed/timed-out transactions **shall** roll back with $0$ partial balance mutations; duplicate idempotency keys **shall** cause $0$ double-debits. | Fault-Injection & Concurrency Tests |
| **Product (Safety - Gateway)** | Circuit Breaker & Fraud Hold | External Payment Gateway calls **shall** time out at $5\text{s}$ and open circuit after $5$ consecutive failures; transfers $> \$2,500$ **shall** enforce step-up MFA. | Chaos / Mock Gateway Tests |
| **Product (Speed)** | Latency | Balance inquiries and atomic internal transactions **shall** complete in $< 1.5\text{s}$ (p95) at $50$ concurrent users; external payments $< 4.0\text{s}$ (p95). | Apache JMeter / k6 Load Test |
| **Product (Reliability)** | Availability & Recovery | Uptime **shall** be $\ge 99.9\%$; Recovery Point Objective (**RPO**) $\le 1\text{ min}$; Recovery Time Objective (**RTO**) $\le 15\text{ min}$; **MTTR** $< 5\text{ min}$. | Uptime Logs & Failover Drill |
| **Product (Usability)** | Accessibility & Learnability | UI **shall** meet WCAG 2.1 Level AA contrast/keyboard standards; first-time users **shall** complete core flows in $\le 4$ steps with $< 10\text{ min}$ training. | Heuristic & Usability Testing |
| **Product (Portability)** | Environment & Browsers | Backend **shall** run in OCI/Docker containers across Linux/macOS/Windows; UI **shall** support latest 2 versions of Chrome, Firefox, Edge, Safari. | Cross-Browser & Container CI |
| **Organizational** | CI/CD & Quality Gates | PRs to `develop`/`main` **shall** achieve $\ge 85\%$ automated unit/integration coverage, $0$ critical SAST/dependency alerts, and $\ge 1$ peer approval. | GitHub Actions CI Pipeline |
| **External (Legal)** | Auditability & Privacy | 100% of monetary transactions, lockouts, freezes, and resets **shall** emit immutable UTC-timestamped audit records retained $\ge 7\text{ years}$. | Audit Log Integrity Review |

---

## 7. Graphical Models & Tabular Use Case Specifications

Figure 7.1 *(updated per Section 2 PlantUML specification)* models the boundary `'Secure Banking Application'` interacting strictly with **`Core Banking Backend`** (never directly with a raw database), **`Authentication Server`**, **`External Payment Gateway`**, **`Notification Service`**, and **`Immutable Audit Service`**.

![Figure 7.1: UML Use Case Diagram — Secure Banking Application](./secure_banking_usecase_diagram.png)

### Use Case UC-01: Log In
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer \| Secondary: Authentication Server, Notification Service |
| **Preconditions:** | Registered account; status $\ne$ `LOCKED` and $\ne$ `FROZEN`; TLS 1.3 active. |
| **Main Flow:** | 1. Customer submits User ID & Password.<br>2. Auth Server verifies BCrypt (cost 12) hash.<br>3. System executes *Verify MFA Credentials* (`<<include>>`) via TOTP.<br>4. Auth Server issues 15-min session token and loads dashboard. |
| **Extensions:** | 2a. Invalid credentials ($< 3$ tries): increment counter, return `ERR_INVALID_CREDENTIALS`.<br>2b. $3$ consecutive failures in $5\text{m}$: trigger *Lock Account* (`<<extend>>`) for $15\text{m}$, notify user, log audit event.<br>1a. Account `FROZEN`: reject with `ERR_ACCOUNT_FROZEN` and direct to recovery/staff support. |
| **Postconditions:** | Active session token issued, or account locked with audit entry. |

### Use Case UC-02: Create Account
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer, Authorized Bank Staff \| Secondary: Core Banking Backend |
| **Preconditions:** | User authenticated; KYC profile submitted. |
| **Main Flow:** | 1. User selects *Create Current Account* or *Create Savings Account* (Generalization).<br>2. System executes *Evaluate Trust Score & Risk* (`<<include>>`) computing $T \in [0, 100]$.<br>3. For Current Account ($T \ge 50$), assign $L_{\max} = \$500$ ($T \ge 75$) or $\$200$ ($50 \le T < 75$).<br>4. For Savings Account ($T \ge 30$), configure $r = 2.5\%$, $B_{\min} = \$100$, $L_{\max} = \$0$, validate opening deposit $\ge \$100$.<br>5. Backend persists `ACTIVE` account. |
| **Extensions:** | 2a. $T < 30$: trigger *Reject Below Min Floor / High Risk* (`<<extend>>`), return `ERR_KYC_MANUAL_REVIEW_REQUIRED`.<br>3a. $30 \le T < 50$ requesting Current Account: reject overdraft/Current with `ERR_RISK_THRESHOLD_EXCEEDED`.<br>4a. Savings deposit $< \$100$: trigger `<<extend>>`, return `ERR_MIN_BALANCE_FLOOR`. |
| **Postconditions:** | Risk-tiered Current or Savings account persisted as `ACTIVE`, or rejected/queued for staff review. |

### Use Case UC-03: Withdraw Funds
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer \| Secondary: Core Banking Backend |
| **Preconditions:** | Authenticated session; Account status = `ACTIVE`; valid `X-Idempotency-Key`. |
| **Main Flow:** | 1. Customer enters target account and withdrawal amount $A > \$0.00$.<br>2. Backend executes *Verify Balance & Limits* (`<<include>>`) with row lock.<br>3. Backend deducts $A$, appends debit ledger & immutable audit entry, returns receipt. |
| **Extensions:** | 2a. Insufficient balance/floor/overdraft breach: trigger *Display Insufficient Funds / Limit Error* (`<<extend>>`), rollback, return `ERR_INSUFFICIENT_FUNDS`.<br>2b. Daily limit ($> \$2,000$) breached: rollback, return `ERR_DAILY_LIMIT_EXCEEDED`.<br>1a. Duplicate idempotency key: return cached result safely. |
| **Postconditions:** | Balance atomically decremented; immutable debit log recorded. |

### Use Case UC-04: Check Balance
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer \| Secondary: Core Banking Backend |
| **Preconditions:** | Authenticated session; Account owned by Customer. |
| **Main Flow:** | 1. Customer selects account.<br>2. Backend returns consistent balance, Trust Tier, available withdrawal/overdraft capacity, and paginated history in $< 1.5\text{s}$. |
| **Extensions:** | 1a. Unauthorized account access: reject with `ERR_FORBIDDEN_RESOURCE` and log security alert.<br>1b. Session expired: reject with `ERR_UNAUTHORIZED_ACCESS` (client prompts re-authentication). |
| **Postconditions:** | Account summary displayed; ledger state unmodified. |

### Use Case UC-05: Deposit Funds
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer \| Secondary: Core Banking Backend |
| **Preconditions:** | Authenticated session; Account status = `ACTIVE`; valid `X-Idempotency-Key`. |
| **Main Flow:** | 1. Customer enters amount $D > \$0.00$.<br>2. Backend locks account row, computes $\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} + D$, records credit ledger & audit entry, returns receipt. |
| **Extensions:** | 1a. $D \le \$0.00$ or $> 2$ decimals: reject with `ERR_INVALID_DEPOSIT_AMOUNT`.<br>2a. $D \ge \$10,000.00$: apply AML audit flag per `DR-3`.<br>2b. Backend write failure: full rollback, return `ERR_TX_ROLLBACK`. |
| **Postconditions:** | Balance atomically incremented; immutable credit log recorded. |

### Use Case UC-06: Transfer Funds (*New*)
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer \| Secondary: Core Banking Backend |
| **Preconditions:** | Authenticated `ACTIVE` session; Source & Destination `ACTIVE`; valid `X-Idempotency-Key`. |
| **Main Flow:** | 1. Customer specifies Source Account, Destination Account, and Amount $M > \$0.00$.<br>2. Backend validates $\text{Source} \ne \text{Destination}$, acquires deterministic ordered row locks, and executes *Verify Balance & Limits* (`<<include>>`).<br>3. If $M > \$2,500.00$, customer completes step-up MFA.<br>4. Backend atomically debits Source, credits Destination, records paired ledger entries, and returns transfer confirmation. |
| **Extensions:** | 2a. $\text{Source} = \text{Destination}$: return `ERR_SELF_TRANSFER_NOT_ALLOWED`.<br>2b. Destination invalid/`FROZEN`/`CLOSED`: return `ERR_INVALID_DESTINATION_ACCOUNT`.<br>2c. Insufficient funds: trigger *Display Insufficient Funds / Limit Error* (`<<extend>>`), rollback, return `ERR_INSUFFICIENT_FUNDS`.<br>2d. Lock timeout: rollback, return `ERR_CONCURRENT_TX_CONFLICT`. |
| **Postconditions:** | Zero-sum debit/credit committed atomically across both accounts. |

### Use Case UC-07: Make Payment (*New*)
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer \| Secondary: Core Banking Backend, External Payment Gateway |
| **Preconditions:** | Authenticated `ACTIVE` session; registered Merchant/Biller ID; valid `X-Idempotency-Key`. |
| **Main Flow:** | 1. Customer selects Source Account, Merchant/Biller, Invoice Ref, and Amount $P > \$0.00$.<br>2. Backend executes *Verify Balance & Limits* (`<<include>>`) and places `PENDING_SETTLEMENT` hold.<br>3. Backend transmits signed request to External Payment Gateway ($5\text{s}$ timeout).<br>4. Gateway returns `SETTLED`; Backend finalizes debit, writes audit log, and issues receipt. |
| **Extensions:** | 2a. Insufficient funds: trigger `<<extend>>`, return `ERR_INSUFFICIENT_FUNDS`.<br>3a. Gateway declines or times out: trigger *Handle Gateway Failure / Rollback* (`<<extend>>`), release hold atomically, return `ERR_PAYMENT_DECLINED` or `ERR_PAYMENT_GATEWAY_TIMEOUT`. |
| **Postconditions:** | Merchant payment settled and debited, or hold fully rolled back with zero fund loss. |

### Use Case UC-08: Recover Credentials & Account (*New*)
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Customer, Authorized Bank Staff \| Secondary: Authentication Server, Notification Service |
| **Preconditions:** | Registered account; verified secondary contact channel or KYC documents. |
| **Main Flow:** | 1. Customer selects Password Reset, MFA Recovery, or Account Unlock.<br>2. System executes *Verify Recovery Identity & Backup Codes* (`<<include>>`) via 15-min SHA-256 reset token or backup code / Staff KYC check.<br>3. Auth Server updates BCrypt password (non-repeating last 5) or rebinds MFA, revokes all prior sessions, applies 24h $\$200$ cooldown on MFA reset, and logs recovery event. |
| **Extensions:** | 2a. Expired/invalid token or $> 3$ failed recovery attempts: abort with `ERR_RECOVERY_TOKEN_INVALID` and escalate security alert.<br>1a. `FROZEN` account: requires Authorized Bank Staff clearance (`SR-1.5`). |
| **Postconditions:** | Credentials restored safely with active sessions invalidated and audit entry logged. |

### Use Case UC-09: Generate Admin & Risk Reports (*New*)
| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Authorized Bank Staff / Admin \| Secondary: Core Banking Backend, Immutable Audit Service |
| **Preconditions:** | Authenticated user with `BANK_STAFF` or `ADMIN_AUDITOR` role. |
| **Main Flow:** | 1. Admin selects Report Type (Transaction Summary, Security/Audit, or Risk & P/L Exposure) and date range.<br>2. Backend executes *Calculate Expected Loss & Net Profit* (`<<include>>`) computing $EL = PD \times EAD \times LGD$ and $NRP = GP - EL$.<br>3. System renders report and optionally exports signed CSV/PDF. |
| **Extensions:** | 1a. Non-admin role attempts access: reject with `ERR_FORBIDDEN_ROLE` and log audit alert.<br>2a. Customer cohort exhibits $NRP < 0$ for 2 cycles: flag account for overdraft suspension (`SR-2.4`). |
| **Postconditions:** | Verified report generated and export action logged. |

### Use Case UC-10: Freeze / Unfreeze Account (*Reconciliation Note — Figure 7.1 & RTM §8*)
> *Traceability reconciliation (`#92`, no requirement changed):* Figure 7.1 (`secure_banking_usecase_diagram.png`) and the §8 RTM under `UR-9` model **`UC-10: Freeze / Unfreeze Account`** alongside `UC-09`, directly operationalizing existing requirements `SR-1.5`, `SR-4.1`, `SR-4.4`, and `DR-4`. Traceability for `UC-01`–`UC-09` is unchanged; separation-of-duties governance for `ADMIN_AUDITOR` is recorded in accepted [ADR 0013](./adr/0013-separation-of-duties-admin-auditor.md).

| Field | Specification |
| :--- | :--- |
| **Actors:** | Primary: Authorized Bank Staff / Admin (`BANK_STAFF` for freeze & unfreeze; `ADMIN_AUDITOR` for freeze only per `SR-1.5` & ADR 0013) \| Secondary: Core Banking Backend, Immutable Audit Service |
| **Preconditions:** | Authenticated administrative session; target account exists; valid strong `If-Match` version precondition and mandatory reason code (`SR-4.4`). |
| **Main Flow:** | 1. Authorized actor submits freeze (`ACTIVE` $\rightarrow$ `FROZEN`) or `BANK_STAFF` submits unfreeze (`FROZEN` $\rightarrow$ `ACTIVE`) with mandatory reason code (and compliance clearance on unfreeze per `SR-1.5`).<br>2. Backend validates role authorization (`SR-4.1`), optimistic lock version, and account state transition.<br>3. Backend updates account status, immediately revokes active owner sessions (`SR-4.4`), and commits an immutable hash-chained audit record (`DR-4`). |
| **Extensions:** | 1a. Unauthorized role attempts access (e.g., `CUSTOMER`, or `ADMIN_AUDITOR` attempting unfreeze): reject with `ERR_FORBIDDEN_ROLE` and log security audit alert.<br>2a. Account not in expected state (e.g., `CLOSED` or already in target state): reject with `ERR_ACCOUNT_STATE_INVALID`. |
| **Postconditions:** | Account status transitioned atomically, active owner sessions invalidated, and immutable audit entry recorded. |

---

## 8. Requirements Traceability Matrix (RTM) & Change Control

| User Requirement | System / Domain Requirement | UML Use Case | Automated Test Suite (Vitest) |
| :--- | :--- | :--- | :--- |
| **UR-1 [Auth & Lockout]** | SR-1.1, SR-1.2, DR-4 | UC-01: Log In | `AuthenticationLogic.spec.ts` |
| **UR-2 [Risk-Aware Account Creation]** | SR-2.1, SR-2.2, SR-2.3, DR-3 | UC-02: Create Account | `AccountCreationAndRisk.spec.ts` |
| **UR-3 [Balance & Ledger Inquiry]** | SR-3.3, DR-1 | UC-04: Check Balance | `BalanceInquiry.spec.ts` |
| **UR-4 [Monetary Deposit]** | SR-3.2, DR-1, DR-3 | UC-05: Deposit Funds | `DepositAtomic.spec.ts` |
| **UR-5 [Monetary Withdrawal]** | SR-3.1, SR-2.2, SR-2.3, DR-1 | UC-03: Withdraw Funds | `WithdrawalAtomic.spec.ts` |
| **UR-6 [Monetary Transfer]** | SR-3.4, DR-1, DR-2 | UC-06: Transfer Funds | `TransferAtomic.spec.ts` |
| **UR-7 [Bill & Merchant Payment]** | SR-3.5, DR-1, DR-2 | UC-07: Make Payment | `PaymentGatewayAtomic.spec.ts` |
| **UR-8 [Credential & Account Recovery]** | SR-1.3, SR-1.4, SR-1.5 | UC-08: Recover Credentials & Account | `CredentialRecovery.spec.ts` |
| **UR-9 [Admin, Risk Loss & Reporting]** | SR-2.4, SR-4.1 – SR-4.4, DR-4 | UC-09, UC-10 | `AdminRiskReporting.spec.ts` |
| **Cross-Cutting [NFRs & Safety]** | Sec. 6 (TLS, AES, Safety, Load) | All Use Cases | `SecurityAndResilience.spec.ts` |

> **RTM Traceability Note (`UC-10`):** `UC-10: Freeze / Unfreeze Account` is modeled in Figure 7.1 (`secure_banking_usecase_diagram.png`) and reconciled in §7 above; it traces to `UR-9`, `SR-1.5`, `SR-4.1`, `SR-4.4`, and `DR-4` and is verified alongside `UC-09` in `AdminRiskReporting.spec.ts`. No requirements or RTM rows changed.
