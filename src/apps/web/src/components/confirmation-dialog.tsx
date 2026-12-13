import {
  Button,
  CloseIcon,
  DialogBackdrop,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  ShieldCheckIcon,
} from '@workspace/ui'

export interface ConfirmationSummaryRow {
  readonly label: string
  readonly value: string
  readonly monospace?: boolean
  readonly emphasize?: boolean
}

export interface ConfirmationDialogProps {
  readonly open: boolean
  readonly title: string
  readonly description: string
  readonly rows: readonly ConfirmationSummaryRow[]
  readonly notice?: string
  readonly confirmLabel: string
  readonly loadingLabel?: string
  readonly isPending?: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

/**
 * Accessible review/confirmation dialog shown before submitting transfers or merchant payments
 * (Rule 04: `aria-modal="true"`, real focus trap via `@base-ui/react`, Escape cancels).
 */
export function ConfirmationDialog({
  open,
  title,
  description,
  rows,
  notice,
  confirmLabel,
  loadingLabel = 'Submitting',
  isPending = false,
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  return (
    <DialogRoot
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isPending) {
          onCancel()
        }
      }}
    >
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup className="gap-5">
          <header className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <DialogTitle className="font-headline text-headline-lg text-on-surface">
                {title}
              </DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </div>
            <button
              type="button"
              disabled={isPending}
              onClick={onCancel}
              aria-label="Close confirmation dialog"
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
            >
              <CloseIcon size={18} />
            </button>
          </header>

          <dl className="divide-y divide-outline rounded-md border border-outline bg-surface-recessed px-4">
            {rows.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">{row.label}</dt>
                <dd
                  className={
                    row.monospace
                      ? `text-right font-mono font-mono-tabular text-mono-md text-on-surface ${row.emphasize ? 'font-semibold' : ''}`
                      : `text-right text-body-md text-on-surface ${row.emphasize ? 'font-semibold' : ''}`
                  }
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>

          {notice ? (
            <div
              role="note"
              className="flex items-center gap-2.5 rounded-md border border-success-border bg-primary-tint p-3 text-body-sm text-on-primary-tint"
            >
              <ShieldCheckIcon size={18} className="shrink-0" />
              <span>{notice}</span>
            </div>
          ) : null}

          <footer className="flex items-center justify-end gap-3 border-t border-outline pt-3">
            <Button type="button" variant="ghost" disabled={isPending} onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={isPending}
              loadingLabel={loadingLabel}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </footer>
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
