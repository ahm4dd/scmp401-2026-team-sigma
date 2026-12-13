import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'

import { TransactionHistoryPanel } from './components/transaction-history-panel.js'
import { useMyAccounts } from './hooks/use-accounts.js'

export function TransactionsPage() {
  const accountsQuery = useMyAccounts()
  const accounts = accountsQuery.data?.data ?? []

  return (
    <div className="mx-auto grid w-full max-w-screen-xl grid-cols-12 content-start gap-gutter-lg px-4 py-7 md:px-8">
      <div className="col-span-12 flex flex-col gap-1">
        <h1 className="font-headline text-headline-lg text-on-surface">Transaction Activity</h1>
        <p className="text-body-md text-on-surface-muted">
          Immutable UTC ledger history across all your SIGMA Bank accounts.
        </p>
      </div>

      {accountsQuery.error ? (
        <div className="col-span-12">
          <ProblemDetailsBanner problem={accountsQuery.error} />
        </div>
      ) : null}

      <TransactionHistoryPanel title="All Transactions" accounts={accounts} pageSize={20} />
    </div>
  )
}
