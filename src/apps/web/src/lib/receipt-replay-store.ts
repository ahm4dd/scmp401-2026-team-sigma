/**
 * Memory-only tracker for `Idempotent-Replayed: true` receipt identifiers.
 * Never persisted to `window.history.state`, `localStorage`, or `sessionStorage` (Rule 04, IA §2.2).
 */
const replayedReceiptIds = new Set<string>()

export function markReceiptReplayed(receiptId: string): void {
  replayedReceiptIds.add(receiptId)
}

export function isReceiptReplayed(receiptId: string): boolean {
  return replayedReceiptIds.has(receiptId)
}

export function clearReplayedReceipts(): void {
  replayedReceiptIds.clear()
}
