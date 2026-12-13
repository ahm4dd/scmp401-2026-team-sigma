import { clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

import type { ClassValue } from 'clsx'

// These names mirror the --text-* font-size tokens in src/styles/globals.css. Without them
// tailwind-merge reads text-label-lg and friends as text colours and drops text-on-primary from
// buttons: the WCAG 1.4.3 contrast failure the S3-26 axe check found. Add new --text-* tokens here.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'display-balance',
            'balance-card',
            'headline-lg',
            'headline-md',
            'title-md',
            'body-lg',
            'body-md',
            'body-sm',
            'label-lg',
            'label-sm',
            'mono-otp',
            'mono-md',
            'mono-sm',
          ],
        },
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
