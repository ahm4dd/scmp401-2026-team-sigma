import { createBrowserRouter } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'

import { AppLayout } from './layout.js'

function PlaceholderHome() {
  return <p>Application scaffold ready. Feature screens will be implemented with UI/UX specs.</p>
}

export const router = createBrowserRouter([
  {
    path: APP_PATHS.home,
    Component: AppLayout,
    children: [
      {
        index: true,
        Component: PlaceholderHome,
      },
    ],
  },
])
