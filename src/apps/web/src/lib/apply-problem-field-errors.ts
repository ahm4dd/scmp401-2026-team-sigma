import type { ApiProblem } from '@/lib/api-client.js'
import type { FieldPath, FieldValues, UseFormSetError } from 'react-hook-form'

/**
 * Maps RFC 9457 `422 ERR_VALIDATION_FAILED` JSON Pointers (`errors[].pointer`, RFC 6901)
 * onto React Hook Form field errors and focuses the first invalid control (`Rule 04`, `annotations.md` §6.1).
 */
export function applyProblemFieldErrors<TFieldValues extends FieldValues>(
  problem: ApiProblem,
  setError: UseFormSetError<TFieldValues>,
  pointerToField: Readonly<Record<string, FieldPath<TFieldValues>>>,
): boolean {
  if (!problem.errors || problem.errors.length === 0) {
    return false
  }

  let applied = false
  for (const issue of problem.errors) {
    const fieldName = pointerToField[issue.pointer]
    if (!fieldName) {
      continue
    }
    setError(fieldName, { type: 'server', message: issue.detail }, { shouldFocus: !applied })
    applied = true
  }
  return applied
}
