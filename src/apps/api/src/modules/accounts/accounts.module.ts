import { Global, Module } from '@nestjs/common'

import { ACCOUNT_KYC_STATUS_PORT_TOKEN } from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import { ACCOUNT_LEDGER_PORT_TOKEN } from '@/modules/accounts/application/ports/account-ledger.port.js'
import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { ACCOUNTS_UNIT_OF_WORK_TOKEN } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import { IDEMPOTENCY_STORE_PORT_TOKEN } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import { LEDGER_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import { AccountLedgerAdapter } from '@/modules/accounts/application/services/account-ledger.adapter.js'
import { AccountsService } from '@/modules/accounts/application/services/accounts.service.js'
import { IdempotencyCleanupService } from '@/modules/accounts/application/services/idempotency-cleanup.service.js'
import { AuthUserKycStatusAdapter } from '@/modules/accounts/infrastructure/adapters/auth-user-kyc-status.adapter.js'
import { DrizzleAccountsUnitOfWork } from '@/modules/accounts/infrastructure/adapters/drizzle-accounts-unit-of-work.adapter.js'
import { DrizzleAccountRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-account.repository.js'
import { DrizzleIdempotencyStoreRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-idempotency-store.repository.js'
import { DrizzleLedgerRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-ledger.repository.js'
import { AccountsController } from '@/modules/accounts/presentation/controllers/accounts.controller.js'
import { TransactionsController } from '@/modules/accounts/presentation/controllers/transactions.controller.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'
import { IDEMPOTENCY_LOOKUP_PORT_TOKEN } from '@/shared-kernel/application/ports/idempotency-lookup.port.js'

/**
 * Global bounded-context module for Accounts & Ledger (ADR 0003, Rule 01).
 * Exports ACCOUNT_LEDGER_PORT_TOKEN for transfers/ (#35) and payments/ + admin/ (#36),
 * plus read-only IDEMPOTENCY_LOOKUP_PORT_TOKEN for the global IdempotencyInterceptor (#37).
 */
@Global()
@Module({
  controllers: [AccountsController, TransactionsController],
  providers: [
    { provide: CLOCK_PORT_TOKEN, useValue: systemClock },
    { provide: ID_GENERATOR_PORT_TOKEN, useValue: uuidIdGenerator },
    { provide: ACCOUNTS_UNIT_OF_WORK_TOKEN, useClass: DrizzleAccountsUnitOfWork },
    { provide: ACCOUNT_REPOSITORY_PORT_TOKEN, useClass: DrizzleAccountRepository },
    { provide: LEDGER_REPOSITORY_PORT_TOKEN, useClass: DrizzleLedgerRepository },
    { provide: IDEMPOTENCY_STORE_PORT_TOKEN, useClass: DrizzleIdempotencyStoreRepository },
    { provide: IDEMPOTENCY_LOOKUP_PORT_TOKEN, useExisting: IDEMPOTENCY_STORE_PORT_TOKEN },
    { provide: ACCOUNT_KYC_STATUS_PORT_TOKEN, useClass: AuthUserKycStatusAdapter },
    { provide: ACCOUNT_LEDGER_PORT_TOKEN, useClass: AccountLedgerAdapter },
    AccountsService,
    IdempotencyCleanupService,
  ],
  exports: [ACCOUNT_LEDGER_PORT_TOKEN, IDEMPOTENCY_LOOKUP_PORT_TOKEN],
})
export class AccountsModule {}
