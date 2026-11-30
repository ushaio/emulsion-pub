import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useReducedMotion } from 'motion/react'
import { toast } from 'sonner'
import { useImmersiveMode } from './useImmersiveMode'
import { createImmersiveTransition } from './immersive-transition'
import { ImmersiveSetContext, ImmersiveStateContext } from './immersive-context'

export function ImmersiveFrame({ children }: {
  children: ReactNode
}) {
  const [immersive, setImmersive] = useState(false)
  const onExit = () => setImmersive(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const transitionRef = useRef<ReturnType<typeof createImmersiveTransition> | null>(null)
  const teardownRef = useRef(Promise.resolve())
  const exitRef = useRef(onExit)
  const [floating, setFloating] = useState(false)
  const reduceMotion = useReducedMotion()
  useImmersiveMode(floating, onExit)

  useLayoutEffect(() => { exitRef.current = onExit }, [onExit])
  useLayoutEffect(() => {
    const transition = createImmersiveTransition(frameRef.current!, {
      ready: teardownRef.current,
      onFloating: setFloating,
      onError: error => { toast.error(String(error)); exitRef.current() },
    })
    transitionRef.current = transition
    setImmersive(false)
    setFloating(false)
    const unsubscribe = window.__EMULSION__?.immersive.onExit(() => exitRef.current())
    return () => { unsubscribe?.(); teardownRef.current = transition.dispose() }
  }, [])
  useLayoutEffect(() => {
    transitionRef.current!.request(immersive, Boolean(reduceMotion))
  }, [immersive, reduceMotion])

  return (
    <ImmersiveSetContext.Provider value={setImmersive}>
      <ImmersiveStateContext.Provider value={immersive}>
        <div className="min-h-0 min-w-0 flex-1" data-immersive-slot="">
          <div ref={frameRef} data-immersive-frame={immersive ? 'expanded' : 'normal'}
            className="flex h-full min-h-0 min-w-0 overflow-hidden bg-background">
            {children}
          </div>
        </div>
      </ImmersiveStateContext.Provider>
    </ImmersiveSetContext.Provider>
  )
}
