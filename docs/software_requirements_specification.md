# SOFTWARE REQUIREMENTS SPECIFICATION (SRS)
**Project:** Secure Banking Application | **Course:** SCMP 401 Software Engineering Studio

| Field | Details |
| :--- | :--- |
| **Team Name:** | Team SIGMA |
| **Date & Version:** | 2026-11-11 \| Version 1.0 (Milestone 1 Submission) |
| **Document Authors:** | Natheer Nihad (Product Owner), Ahmed Adil (ScrumMaster), Ahmed Emad & Honyar Bahir (System Architect & Security Lead), Lawand Bestoon (UI/UX Developer), Bavin Kawa & Ahmed Emad (Database & Back-End Lead) |
| **Course & Instructor:** | SCMP 401 — Software Engineering Studio \| Dr. Bestoon Hussien |
| **Document Standard:** | Adapted from IEEE 830-1998 & Ian Sommerville Chapter 4 |

---

## Document Preface & Revision History

This Software Requirements Specification (SRS) outlines the functional, non-functional, and system requirements for the Secure Banking Application developed as part of SCMP 401. It serves as the primary technical agreement between project stakeholders, system architects, software developers, and quality assurance engineers.

| Version | Date | Description of Changes | Author(s) | Approved By |
| :--- | :--- | :--- | :--- | :--- |
| v0.1 | 2026-10-28 | Initial draft of User Requirements & System Scope | Natheer Nihad, Lawand Bestoon | Natheer Nihad (Product Owner) |
| v0.5 | 2026-11-04 | Added System Requirements, Account Logic & NFR Metrics | Ahmed Emad, Bavin Kawa | Ahmed Adil (ScrumMaster) |
| v1.0 | 2026-11-11 | Complete Phase 1 SRS with System Specs, Use Case Tables & RTM | Honyar Bahir, Team SIGMA | Dr. Bestoon Hussien |

---

## 1. Introduction & System Vision

### 1.1 Purpose of the System
This document specifies the Secure Web-Based Banking Application developed by Team SIGMA. The platform enables verified customers to authenticate securely, manage Current and Savings accounts under risk-aware policies, view real-time balances, execute atomic deposits, withdrawals, peer/internal transfers, and external bill/merchant payments, and recover compromised credentials. It also empowers Authorized Bank Staff and Administrators with risk exposure analytics, loss projections, and compliance reporting.

### 1.2 Scope, Exclusions & Assumptions
* **In-Scope:** Multi-factor authentication; credential & account recovery; dynamic Trust Score & risk evaluation for account creation and overdraft provisioning; Current Accounts (risk-tiered overdrafts up to $L_{\max} = \$500.00$); Savings Accounts (monthly interest & minimum balance floor $B_{\min} = \$100.00$); real-time balance inquiries; atomic deposits, withdrawals, internal/external transfers, and bill/merchant payments; administrative oversight, risk-loss reporting, and immutable audit logging.
* **Explicitly Out-of-Scope:** Physical ATM/POS hardware drivers, physical branch cash-vault logistics, mortgage/loan underwriting, cryptocurrency trading, and SWIFT international wire clearing.
* **Platform & Verification Assumption:** The Core Banking Backend encapsulates all persistence; no client or UI layer communicates directly with the database. *(Stack Note: Automated verification uses TypeScript/Jest `.spec.ts` suites aligned with the team's Node.js/NestJS backend architecture, mapped 1:1 to the Milestone 1 RTM.)*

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
| **System Test Engineers** | QA Lead & Automated Test Suite (Jest) | Derives unit, concurrency, failure-injection, and load tests directly from verifiable specs and RTM. |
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
* **UR-6 [Monetary Transfer]:** Authenticated customers **shall** be able to transfer funds atomically between their own accounts or to another verified recipient account, subject to balance limits, daily transfer caps, and duplicate-submission protection.
  * *Rationale:* Enables core peer-to-peer and self-account money movement without partial debit/credit states.
  * *Enhancement:* The system **should** allow customers to save verified frequent beneficiaries for faster repeat transfers.
* **UR-7 [Bill & Merchant Payment]:** Authenticated customers **shall** be able to pay registered billers and merchants through an external payment gateway with real-time settlement status, fee transparency, and automatic rollback if settlement fails.
  * *Rationale:* Expands utility from cash holding to everyday commercial and utility payments.
  * *Enhancement:* The system **should** support scheduled recurring bill payments with pre-execution balance alerts.
* **UR-8 [Credential & Account Recovery]:** Customers **shall** be able to securely recover forgotten passwords, replace lost MFA factors using verified backup/identity procedures, and request reactivation of locked or frozen accounts through controlled workflows.
  * *Rationale:* Ensures legitimate users are not permanently locked out while preventing social-engineering account takeovers.
* **UR-9 [Admin Oversight, Risk Governance & Transaction Reporting]:** Authorized Bank Staff and Administrators **shall** be able to generate financial, security, and risk-exposure reports—including projected portfolio losses relative to profit—and freeze or unfreeze high-risk accounts.
  * *Rationale:* Provides regulatory compliance visibility, fraud intervention capability, and quantitative financial risk governance.
---

## 4. Domain Requirements

Derived from banking regulations, accounting standards, and operational law rather than user preferences:

* **DR-1 [Fixed-Point Monetary Precision]:** All monetary balances, interest, fees, and transaction amounts **shall** be stored and computed using exact fixed-point decimal arithmetic (`DECIMAL(19,4)` or integer minor units/cents) rounded via Banker’s Rounding (round half to even). IEEE 754 binary floating-point types **shall never** be used for financial calculations.
* **DR-2 [Double-Entry Conservation]:** Every transfer or payment ledger operation **shall** preserve zero-sum conservation across internal debit/credit ledger legs ($\sum \text{Debits} = \sum \text{Credits}$).
* **DR-3 [KYC & AML Compliance]:** No Current Account with overdraft privileges **shall** be activated without verified KYC identity documentation, and any single transaction $\ge \$10,000.00$ **shall** automatically generate a regulatory Anti-Money Laundering (AML) audit flag.
* **DR-4 [Regulatory Audit Retention]:** Immutable financial and security audit records **shall** be retained in tamper-evident append-only storage for a minimum of $7\text{ years}$.

---




## 4. Detailed System Requirements Specification

System requirements expand user requirements into explicit technical statements detailing exact inputs, outputs, preconditions, postconditions, and exception handling logic.

### 4.1 Authentication & Access Control
* **SR-1.1 [Credential Hashing & MFA Verification]:** Upon user login, the system **shall** prompt for User ID, Password, and a Multi-Factor Authentication (MFA) one-time passcode. Passwords **shall** be salted and hashed using BCrypt (cost factor $12$) prior to verification against the authentication database.
* **SR-1.2 [Brute-Force Lockout Policy]:** If three ($3$) consecutive incorrect password or MFA attempts are detected within $5$ minutes, the system **shall** lock the account for $15$ minutes, block subsequent login attempts during the lockout window, and issue a security audit log.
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
* **SR-3.4 [Atomic Monetary Transfer]:**
  * **Preconditions:** Authenticated `ACTIVE` user; Source and Destination accounts `ACTIVE`; valid idempotency key.
  * **Input:** Source Account ID, Destination Account ID, Amount $M > \$0.00$, Reference Note, Idempotency Key.
  * **Action:** Validate $\text{Source} \ne \text{Destination}$; acquire row locks in deterministic sorted Account ID order (preventing deadlocks); verify daily transfer cap ($\le \$5,000.00/\text{day}$; transfers $> \$2,500.00$ require step-up MFA confirmation); verify sufficient funds/floor/overdraft on Source; atomically debit Source ($-M$) and credit Destination ($+M$); append paired double-entry ledger records; commit.
  * **Exceptions:** Self-transfer $\rightarrow$ `ERR_SELF_TRANSFER_NOT_ALLOWED`; missing/frozen destination $\rightarrow$ `ERR_INVALID_DESTINATION_ACCOUNT`; insufficient balance $\rightarrow$ rollback & `ERR_INSUFFICIENT_FUNDS`; lock contention timeout $\rightarrow$ rollback & `ERR_CONCURRENT_TX_CONFLICT`.
* **SR-3.5 [Bill & Merchant Payment]:**
  * **Preconditions:** Authenticated `ACTIVE` user; valid registered Biller/Merchant ID; valid idempotency key.
  * **Input:** Source Account ID, Merchant/Biller ID, Invoice Reference, Payment Amount $P > \$0.00$, Idempotency Key.
  * **Action:** Validate merchant registry and balance/overdraft constraints; place an atomic `PENDING_SETTLEMENT` ledger hold on Source for $P + \text{Fee}$; invoke `External Payment Gateway` via TLS 1.3 with a $5\text{-second}$ timeout; on gateway `SETTLED` confirmation, finalize debit and write immutable audit log; on decline or timeout, execute compensating atomic release of hold.
  * **Exceptions:** Unknown/inactive merchant $\rightarrow$ `ERR_INVALID_MERCHANT`; insufficient funds $\rightarrow$ `ERR_INSUFFICIENT_FUNDS`; gateway declines card/bill $\rightarrow$ release hold & `ERR_PAYMENT_DECLINED`; gateway timeout/5xx $\rightarrow$ release hold (or mark `PENDING_RECONCILIATION` with automated status polling) & return `ERR_PAYMENT_GATEWAY_TIMEOUT`.

### 4.2 Account Management Logic
* **SR-2.1 [Current Account Overdraft]:** The system **shall** permit negative balances on Current Accounts up to a pre-configured overdraft limit $L_{\text{max}} = \$500.00$. Any withdrawal that would result in a Current Account balance below $-\$500.00$ **shall** be rejected.
* **SR-2.2 [Savings Account Interest]:** The system **shall** calculate and credit monthly interest accrued on active Savings Accounts using $I = B \times (r / 12)$ on the last calendar day of each month, where $B$ is the minimum daily balance recorded during the month and $r = 2.5\%$.
* **SR-2.3 [Savings Balance Floor]:** The system **shall** reject withdrawal requests on Savings Accounts if the resulting balance falls below the minimum required balance $B_{\text{min}} = \$100.00$. Savings Accounts **shall not** permit overdrafts ($L_{\text{max}} = \$0.00$).

### 4.3 Transaction Processing Logic
* **SR-3.1 [Atomic Withdrawal Processing Specification]:**
  * **Preconditions:** Customer authenticated; Account status = `ACTIVE`; Session token valid.
  * **Input:** Account ID, Withdrawal Amount ($A > \$0.00$, precision to two decimal places).
  * **Processing Action:** Within an atomic database transaction, the system checks if $(\text{Balance}_{\text{old}} + L_{\text{max}}) \ge A$ for a Current Account (where $L_{\text{max}} = \$500.00$) or if $(\text{Balance}_{\text{old}} - A) \ge B_{\text{min}}$ for a Savings Account (where $B_{\text{min}} = \$100.00$). If satisfied, deduct $A$ from $\text{Balance}_{\text{old}}$ and append an immutable debit record to the database ledger.
  * **Postconditions:** Updated $\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} - A$; immutable audit log committed; system dispatches withdrawal acknowledgment.
  * **Exception Handling:** If balance or floor constraints are violated, the transaction is aborted, database state rolls back completely, and the system returns `ERR_INSUFFICIENT_FUNDS`.

* **SR-3.2 [Atomic Deposit Processing Specification]:**
  * **Preconditions:** Customer authenticated; Account status = `ACTIVE`; Session token valid.
  * **Input:** Account ID, Deposit Amount ($D > \$0.00$, precision to two decimal places).
  * **Processing Action:** Within an atomic database transaction, the system validates $D > \$0.00$, computes $\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} + D$, updates the account record in the Core Banking Database, and appends an immutable credit record to the transaction ledger.
  * **Postconditions:** Updated $\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} + D$; immutable audit log entry committed; deposit confirmation receipt returned.
  * **Exception Handling:** If $D \le \$0.00$ or a database write error occurs, the transaction is aborted, uncommitted state rolls back, and the system returns `ERR_INVALID_DEPOSIT_AMOUNT`.

* **SR-3.3 [Real-Time Balance Inquiry Specification]:**
  * **Preconditions:** Customer authenticated; Session token valid; Customer authorized to access Account ID.
  * **Input:** Account ID.
  * **Processing Action:** System executes a read-consistent query against the Core Banking Database to retrieve current balance $B$, account type (`CURRENT` or `SAVINGS`), effective available withdrawal limit, and recent ledger entries.
  * **Postconditions:** Account balance remains unchanged (read-only query); formatted account summary is returned to the client interface within $< 1.5\text{ seconds}$.
  * **Exception Handling:** If the session token has expired or access is unauthorized, the query is rejected with `ERR_UNAUTHORIZED_ACCESS` and the user is redirected to Log In.

---

## 5. Non-Functional Requirements & Metrics

Non-functional requirements specify whole-system properties and operational constraints. They are categorized into Product, Organizational, and External requirements and defined using quantitative, testable metrics.

| NFR Category | Metric Property | Target Quantitative Requirement | Validation Method |
| :--- | :--- | :--- | :--- |
| **Product (Security - Transit)** | Network Encryption | All network traffic between client and server shall use TLS 1.3 encryption. | Wireshark Network Audit |
| **Product (Security - Storage)** | Data & Password Cryptography | Account data at rest shall be encrypted using AES-256; user passwords shall be hashed via BCrypt (cost factor $12$). | Database & Security Unit Tests |
| **Product (Speed)** | Response Time | Balance inquiries and atomic transactions shall complete in $< 1.5\text{ seconds}$ under a load of $50$ concurrent requests. | Apache JMeter Load Test |
| **Product (Availability)** | System Uptime | Operational availability shall be $\ge 99.9\%$ during scheduled banking hours. | Server Uptime Monitor Logs |
| **Organizational** | CI/CD & Dev Process | All feature branches shall pass automated TypeScript (Jest) unit tests and receive peer review prior to PR merge into `develop` or `main`. | GitHub Actions CI Pipeline |
| **External (Legal)** | Audit Trail | Every monetary transfer and login lockout shall append an immutable log entry with UTC timestamp, User ID, Account ID, and amount. | Database Audit Review |

---

## 6. Graphical Models & Tabular Use Case Specification

Section 6 defines the interaction boundaries between Primary Actors (Customer) and Secondary Actors (Authentication Server and Core Banking Database). Figure 6.1 illustrates the system-level UML Use Case Diagram, followed by detailed tabular specifications for all five core use cases (UC-01 through UC-05).

![Figure 6.1: UML Use Case Diagram — Secure Banking Application](./secure_banking_usecase_diagram.drawio.png)

### Use Case UC-01: Log In
| Field | Specification |
| :--- | :--- |
| **Use Case ID & Name:** | **UC-01: Log In** |
| **Primary Actor:** | Customer (Left-hand initiating user) |
| **Secondary Actor:** | Authentication Server (Right-hand reactionary system) |
| **Description:** | Authenticates a customer using User ID, BCrypt-verified password, and MFA one-time passcode before granting session access. |
| **Preconditions:** | Customer holds a registered account; Account status is not `LOCKED`; TLS 1.3 connection is active. |
| **Main Success Scenario:** | 1. Customer enters User ID and Password.<br>2. System hashes password with BCrypt (cost factor $12$) and verifies credentials against Authentication Server.<br>3. System executes *Verify MFA Credentials* (`<<include>>`) by validating the one-time passcode.<br>4. System issues an encrypted session token and loads the account dashboard. |
| **Extensions (`<<extend>>`):** | 2a. *Invalid Password or MFA ($< 3$ attempts):* System increments failure counter and prompts user to retry.<br>2b. *Three Consecutive Failed Attempts within $5$ Minutes:* System triggers *Lock Account* (`<<extend>>`), locks account for $15$ minutes, and records a security audit log. |
| **Postconditions:** | Authenticated session token is active, or account is locked for $15$ minutes with an audit entry. |

### Use Case UC-02: Create Account
| Field | Specification |
| :--- | :--- |
| **Use Case ID & Name:** | **UC-02: Create Account** |
| **Primary Actor:** | Authenticated Customer / Authorized Bank Staff (Left-hand initiating user) |
| **Secondary Actor:** | Core Banking Database (Right-hand reactionary system) |
| **Description:** | Establishes a new Current Account or Savings Account (via Use Case Generalization) linked to the authenticated customer profile. |
| **Preconditions:** | User is authenticated; identity verification is complete; session token is active. |
| **Main Success Scenario:** | 1. User selects specialized account type: *Create Current Account* or *Create Savings Account*.<br>2. For a Current Account, system configures overdraft limit $L_{\text{max}} = \$500.00$.<br>3. For a Savings Account, system configures monthly interest rate $r = 2.5\%$ ($I = B \times (r / 12)$), minimum balance floor $B_{\text{min}} = \$100.00$, and $L_{\text{max}} = \$0.00$.<br>4. System validates the opening balance and persists the new `ACTIVE` account in the Core Banking Database. |
| **Extensions (`<<extend>>`):** | 4a. *Initial Savings Deposit Below $\$100.00$:* System triggers *Reject Below Minimum Floor* (`<<extend>>`), rejects creation with `ERR_MIN_BALANCE_FLOOR`, and prompts for a valid opening deposit. |
| **Postconditions:** | New Current or Savings account record is persisted in the database with status = `ACTIVE`. |

### Use Case UC-03: Withdraw Funds
| Field | Specification |
| :--- | :--- |
| **Use Case ID & Name:** | **UC-03: Withdraw Funds** |
| **Primary Actor:** | Authenticated Customer (Left-hand initiating user) |
| **Secondary Actor:** | Core Banking Database / Core Ledger System (Right-hand reactionary system) |
| **Description:** | Customer requests an atomic monetary withdrawal from a designated Current or Savings account. |
| **Preconditions:** | User is successfully authenticated; session token is active; Account status = `ACTIVE`. |
| **Main Success Scenario:** | 1. Customer selects target account and enters withdrawal amount $A > \$0.00$.<br>2. System executes *Verify Balance* (`<<include>>`) against Current Account overdraft limit ($L_{\text{max}} = \$500.00$) or Savings Account minimum floor ($B_{\text{min}} = \$100.00$).<br>3. System deducts amount $A$ ($\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} - A$) within an atomic transaction.<br>4. System executes *Record Immutable Audit Log* (`<<include>>`), updates the database ledger, and dispatches withdrawal confirmation. |
| **Extensions (`<<extend>>`):** | 2a. *Insufficient Funds or Floor Breach:* System triggers *Display Overdraft / Floor Warning* (`<<extend>>`), aborts transaction, rolls back database state, and returns `ERR_INSUFFICIENT_FUNDS`.<br>1a. *Invalid Auth:* Session expires $\rightarrow$ System redirects to *Log In* (`<<include>>`). |
| **Postconditions:** | Account balance is atomically updated; immutable debit transaction audit log is recorded. |

### Use Case UC-04: Check Balance
| Field | Specification |
| :--- | :--- |
| **Use Case ID & Name:** | **UC-04: Check Balance** |
| **Primary Actor:** | Authenticated Customer (Left-hand initiating user) |
| **Secondary Actor:** | Core Banking Database (Right-hand reactionary system) |
| **Description:** | Customer queries real-time balance, available withdrawal capacity, and recent ledger entries for a selected Current or Savings account. |
| **Preconditions:** | User is successfully authenticated; session token is active; Account status = `ACTIVE`. |
| **Main Success Scenario:** | 1. Customer selects an active Current or Savings account from the dashboard.<br>2. System queries the Core Banking Database for current balance $B$, applicable account constraints ($L_{\text{max}}$ or $B_{\text{min}}$), and recent transactions.<br>3. System renders the formatted balance summary within $< 1.5\text{ seconds}$. |
| **Extensions (`<<extend>>`):** | 1a. *Session Expired:* System rejects query with `ERR_UNAUTHORIZED_ACCESS` and redirects to *Log In* (`<<include>>`). |
| **Postconditions:** | Current balance and ledger history are displayed to the customer with no modification to account state. |

### Use Case UC-05: Deposit Funds
| Field | Specification |
| :--- | :--- |
| **Use Case ID & Name:** | **UC-05: Deposit Funds** |
| **Primary Actor:** | Authenticated Customer (Left-hand initiating user) |
| **Secondary Actor:** | Core Banking Database / Core Ledger System (Right-hand reactionary system) |
| **Description:** | Customer executes an atomic monetary deposit into a designated active Current or Savings account. |
| **Preconditions:** | User is successfully authenticated; session token is active; Account status = `ACTIVE`. |
| **Main Success Scenario:** | 1. Customer selects target account and enters deposit amount $D > \$0.00$.<br>2. System validates that $D$ is a positive monetary value.<br>3. System computes $\text{Balance}_{\text{new}} = \text{Balance}_{\text{old}} + D$ and updates the account balance within an atomic database transaction.<br>4. System executes *Record Immutable Audit Log* (`<<include>>`) and displays a deposit confirmation receipt. |
| **Extensions (`<<extend>>`):** | 2a. *Invalid Deposit Amount ($D \le \$0.00$):* System rejects input and returns `ERR_INVALID_DEPOSIT_AMOUNT`.<br>3a. *Database Write Failure:* System aborts transaction, rolls back state, and returns `ERR_TX_ROLLBACK`. |
| **Postconditions:** | Account balance is atomically incremented by $D$; immutable credit transaction audit log is recorded. |

---

## 7. Requirements Traceability & Change Control

Requirements traceability links high-level user needs to detailed system specifications and automated unit tests. Change management governs how evolving requirements are evaluated, approved, and tracked.

| User Requirement | System Requirement | UML Use Case | Automated TypeScript Test (Jest) |
| :--- | :--- | :--- | :--- |
| **UR-1 [Security & Authentication]** | SR-1.1, SR-1.2 | UC-01: Log In | `AuthenticationLogic.spec.ts` |
| **UR-2 [Account Creation & Types]** | SR-2.1, SR-2.2, SR-2.3 | UC-02: Create Account | `AccountCreation.spec.ts` |
| **UR-3 [Balance & Ledger Inquiry]** | SR-3.3 | UC-04: Check Balance | `BalanceInquiry.spec.ts` |
| **UR-4 [Monetary Deposit]** | SR-3.2 | UC-05: Deposit Funds | `DepositAtomic.spec.ts` |
| **UR-5 [Monetary Withdrawal]** | SR-3.1, SR-2.1, SR-2.3 | UC-03: Withdraw Funds | `WithdrawalAtomic.spec.ts` |

### 7.1 Formal Change Management Pipeline
1. **Problem Analysis:** Any proposed requirement modification or defect report is logged as a GitHub Issue and reviewed by the Product Owner to verify business validity.
2. **Change Analysis & Costing:** The System Architect and Database Lead trace affected downstream System Requirements (SR), UML Use Cases (UC), and TypeScript (Jest) unit tests using the RTM above to assess ripple effects and sprint effort.
3. **Change Implementation:** Approved changes are implemented on an isolated `feature/*` branch, verified against automated TypeScript (Jest) test suites in the GitHub Actions CI pipeline, and merged into `develop` via peer-reviewed Pull Request.
