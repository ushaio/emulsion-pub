import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'
import { toast } from 'sonner'
import { localLibraryApi } from '@/features/library/local/api'
import type { MobileTransferState } from './types'
import { getErrorMessage } from '@/pages/settings/shared'

export function useMobileTransfer(onReceived: () => void) {
  const [state, setState] = useState<MobileTransferState | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const [confirmId, setConfirmId] = useState('')
  const sessionId = useRef('')
  const revision = useRef(0)
  const mounted = useRef(false)
  const starting = useRef(false)
  const panelVersion = useRef(0)
  const received = useRef(onReceived)
  received.current = onReceived

  const refresh = useCallback(async () => {
    const request = ++revision.current
    const next = await localLibraryApi.mobileTransferState()
    if (!mounted.current || revision.current !== request) return
    const id = next.active ? next.sessionId : ''
    if (sessionId.current && sessionId.current !== id) {
      setOpen(false)
      setConfirmId('')
    }
    sessionId.current = id
    setState(next.active ? next : null)
  }, [])

  useEffect(() => {
    mounted.current = true
    const sync = () => void refresh().catch(err => toast.error(getErrorMessage(err)))
    const off = Events.On('mobile-transfer:event', event => {
      const payload = event.data as { type: string }
      if (payload.type === 'received') received.current()
      sync()
    })
    sync()
    return () => {
      mounted.current = false
      revision.current++
      off()
    }
  }, [refresh])

  const show = async () => {
    setOpen(true)
    if (starting.current) return
    starting.current = true
    setBusy(true)
    setError('')
    try {
      if (!sessionId.current) {
        const current = await localLibraryApi.mobileTransferState()
        const active = current.active ? current : await localLibraryApi.startMobileTransfer(crypto.randomUUID())
        sessionId.current = active.sessionId
      }
      await refresh()
    } catch (err) {
      const message = getErrorMessage(err)
      setError(message)
      toast.error(message)
    } finally {
      starting.current = false
      setBusy(false)
    }
  }

  const stop = async (force: boolean) => {
    const id = force ? confirmId : sessionId.current
    if (!id || id !== sessionId.current || stopping) return
    const version = panelVersion.current
    setStopping(true)
    try {
      const result = await localLibraryApi.stopMobileTransfer(id, force)
      if (result.requiresConfirmation && id === sessionId.current && version === panelVersion.current) setConfirmId(id)
      await refresh()
    } catch (err) {
      toast.error(getErrorMessage(err))
    } finally {
      setStopping(false)
    }
  }

  const hide = useCallback(() => {
    panelVersion.current++
    setOpen(false)
    setConfirmId('')
  }, [])

  return { state, open, busy, error, show, hide, refresh, stop, stopping,
    confirmStop: Boolean(confirmId), cancelStop: () => setConfirmId('') }
}
