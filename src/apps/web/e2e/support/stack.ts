/**
 * Where the browser journeys find the stack. Defaults match `.env.example` and the CI
 * `web-e2e` job: the SPA on :8080 calls the API on :3000 cross-origin (`VITE_API_URL`).
 */
export const WEB_BASE_URL = process.env['E2E_BASE_URL'] ?? 'http://localhost:8080'

export const API_ORIGIN = process.env['E2E_API_ORIGIN'] ?? 'http://localhost:3000'

/** Value of `VITE_API_URL` for the SPA the suite starts (ignored when a dev server is reused). */
export const SPA_API_URL = process.env['VITE_API_URL'] ?? `${API_ORIGIN}/api/v1`
