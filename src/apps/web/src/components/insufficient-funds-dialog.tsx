import {
  AlertCircleIcon,
  Button,
  DialogBackdrop,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from '@workspace/ui'

import type { ApiProblem } from '@/lib/api-client.js'

export interface InsufficientFundsDialogProps {
  readonly open: boolean
  readonly problem: ApiProblem | null
  readonly onClose: () => void
  readonly actionLabel?: string
}

/**
 * Accessible alert dialog for `422 ERR_INSUFFICIENT_FUNDS` responses (SR-2.2, SR-2.3, SR-3.1/3.4/3.5).
 * Displays the exact RFC 9457 `detail`, `errorCode`, and `requestId`.
 */
export function InsufficientFundsDialog({
  open,
  problem,
  onClose,
  actionLabel = 'Edit Transfer Amount',
}: InsufficientFundsDialogProps) {
  return (
    <DialogRoot
      open={open && problem !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose()
        }
      }}
    >
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup role="alertdialog" className="gap-5">
          {problem ? (
            <>
              <div className="flex items-start gap-3.5">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-error-border bg-error-bg text-error"
                  aria-hidden="true"
                >
                  <AlertCircleIcon size={20} />
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <DialogTitle>Insufficient funds</DialogTitle>
                  <DialogDescription className="text-pretty tabular-nums">
                    {problem.detail}
                  </DialogDescription>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-md border border-error-border bg-error-bg px-3.5 py-2.5">
                <span className="font-mono font-mono-tabular text-mono-sm text-error">
                  {problem.errorCode} · {problem.requestId}
                </span>
              </div>

              <div className="flex justify-end pt-1">
                <Button type="button" variant="primary" fullWidth onClick={onClose}>
                  {actionLabel}
                </Button>
              </div>
            </>
          ) : null}
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
