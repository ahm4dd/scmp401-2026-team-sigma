# 02. Coding Conventions, Banking Patterns & Security Rules

Every human and AI-generated TypeScript file MUST obey these standards.

---

## 1. TypeScript & Naming Conventions
* **Compiler Strictness:** `"strict": true`, `"noImplicitAny": true`, `"strictNullChecks": true`. Using `any` or `@ts-ignore` is **strictly forbidden** (use `unknown` + type narrowing).
* **File Naming:** `kebab-case` with architectural suffix: `create-transfer.dto.ts`, `transfer.orm-entity.ts`, `transfer.mapper.ts`, `trust-score.domain.ts`.
* **Class/Symbol Naming:** `PascalCase` for Classes/Interfaces/Enums (`AccountsService`, `AccountRepositoryPort`); `camelCase` for variables/methods; `UPPER_SNAKE_CASE` for constants and error codes.
* **Controller Thinness Rule:** Controllers handle ONLY routing, `@UseGuards()`, `@ApiOperation()` Swagger docs, and calling one Use Case service method. Zero `if/else` business rules in controllers.

---

## 2. Fixed-Point Banking Math (`DR-1` — Mandatory Pattern)
JavaScript IEEE 754 floats fail `0.1 + 0.2 === 0.3`. Store money as `DECIMAL(19,4)` in PostgreSQL and pass money as **decimal strings** (`"500.0000"`) across DTOs/Domain, computing exclusively via `decimal.js`:

```typescript
// /src/backend/src/common/utils/money.util.ts
import Decimal from 'decimal.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_EVEN }); // Banker's Rounding

export class Money {
  static parse(value: string | number): Decimal {
    const d = new Decimal(value);
    if (!d.isFinite() || d.decimalPlaces() > 2) {
      throw new Error('Invalid monetary precision');
    }
    return d;
  }

  static toDbString(d: Decimal): string {
    return d.toFixed(4); // Matches DECIMAL(19,4)
  }

  static monthlyInterest(minDailyBalance: Decimal, annualRate = '0.025'): Decimal {
    return minDailyBalance.mul(annualRate).div(12).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
  }
}