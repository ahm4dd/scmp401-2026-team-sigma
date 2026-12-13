import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

import { cn } from '@/lib/cn.js'

import type { ReactNode } from 'react'

interface ModalDepthContextValue {
  readonly openModalCount: number
  readonly isModalOpen: boolean
  readonly incrementModalCount: () => void
  readonly decrementModalCount: () => void
}

const DEFAULT_MODAL_DEPTH_CONTEXT: ModalDepthContextValue = {
  openModalCount: 0,
  isModalOpen: false,
  incrementModalCount: () => {},
  decrementModalCount: () => {},
}

const ModalDepthContext = createContext<ModalDepthContextValue>(DEFAULT_MODAL_DEPTH_CONTEXT)

export interface ModalDepthProviderProps {
  readonly children: ReactNode
}

export function ModalDepthProvider({ children }: ModalDepthProviderProps) {
  const [openModalCount, setOpenModalCount] = useState(0)

  const incrementModalCount = useCallback(() => {
    setOpenModalCount((count) => count + 1)
  }, [])

  const decrementModalCount = useCallback(() => {
    setOpenModalCount((count) => Math.max(0, count - 1))
  }, [])

  const value = useMemo<ModalDepthContextValue>(
    () => ({
      openModalCount,
      isModalOpen: openModalCount > 0,
      incrementModalCount,
      decrementModalCount,
    }),
    [openModalCount, incrementModalCount, decrementModalCount],
  )

  return <ModalDepthContext.Provider value={value}>{children}</ModalDepthContext.Provider>
}

export function useModalDepthStage(): {
  readonly isModalOpen: boolean
  readonly openModalCount: number
} {
  const { isModalOpen, openModalCount } = useContext(ModalDepthContext)
  return { isModalOpen, openModalCount }
}

export function useRegisterOpenModal(open: boolean): void {
  const { incrementModalCount, decrementModalCount } = useContext(ModalDepthContext)

  useEffect(() => {
    if (!open) {
      return
    }
    incrementModalCount()
    return () => {
      decrementModalCount()
    }
  }, [open, incrementModalCount, decrementModalCount])
}

export interface ModalDepthStageProps {
  readonly children: ReactNode
  readonly className?: string
}

/**
 * Depth-receding outer viewport stage (iOS sheet presentation physics).
 * Recedes smoothly when any Dialog is open while keeping motion accessible.
 */
export function ModalDepthStage({ children, className }: ModalDepthStageProps) {
  const { isModalOpen } = useModalDepthStage()

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#ECE8E1]">
      <div
        data-modal-receded={isModalOpen ? 'true' : 'false'}
        className={cn(
          'min-h-screen w-full origin-top overflow-x-clip bg-surface transition-[transform,border-radius,filter] duration-[260ms] ease-tactile',
          isModalOpen &&
            'motion-safe:will-change-transform motion-safe:scale-[0.978] motion-safe:rounded-2xl motion-safe:brightness-[0.96]',
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}
