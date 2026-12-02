import { flushSync } from 'react-dom'

type Listener = (entry: ResizeObserverEntry) => void

const listeners = new Map<Element, Set<Listener>>()
let observer: ResizeObserver | null = null

export function observeLayoutSize(element: Element, listener: Listener) {
  if (!observer) {
    observer = new ResizeObserver(entries => {
      flushSync(() => {
        for (const entry of entries) {
          for (const notify of listeners.get(entry.target) ?? []) notify(entry)
        }
      })
    })
  }
  let callbacks = listeners.get(element)
  if (!callbacks) {
    callbacks = new Set()
    listeners.set(element, callbacks)
    observer.observe(element)
  }
  callbacks.add(listener)
  return () => {
    callbacks.delete(listener)
    if (callbacks.size === 0) {
      observer?.unobserve(element)
      listeners.delete(element)
    }
    if (listeners.size === 0) {
      observer?.disconnect()
      observer = null
    }
  }
}
