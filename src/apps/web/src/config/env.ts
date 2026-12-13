import { z } from 'zod'

const webEnvSchema = z.object({
  VITE_API_URL: z.string().min(1).default('/api/v1'),
})

export const env = webEnvSchema.parse({
  VITE_API_URL: import.meta.env.VITE_API_URL || '/api/v1',
})
