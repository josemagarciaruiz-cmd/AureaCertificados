import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react'
import { errorMessage } from '@lib/errors'

export interface UpdateInfo {
  current: string
  latest: string
  available: boolean
  installable: boolean
  pageUrl: string
}

type Phase = 'idle' | 'checking' | 'downloading' | 'installing' | 'drag'

interface UpdateState {
  info: UpdateInfo | null
  phase: Phase
  percent: number
  error: string
  check: () => Promise<void>
  install: () => Promise<void>
}

const Context = createContext<UpdateState | null>(null)
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState('')

  const check = useCallback(async () => {
    setError('')
    setPhase((p) => (p === 'idle' ? 'checking' : p))
    try {
      setInfo(await window.api.updates.check())
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPhase((p) => (p === 'checking' ? 'idle' : p))
    }
  }, [])

  useEffect(() => {
    check()
    const timer = setInterval(check, CHECK_EVERY_MS)
    const off = window.api.updates.onProgress(setPercent)
    return () => { clearInterval(timer); off() }
  }, [check])

  const install = async () => {
    if (!info?.available) return
    if (!info.installable) { window.api.app.openExternal(info.pageUrl); return }
    setError('')
    setPercent(0)
    setPhase('downloading')
    try {
      const { step } = await window.api.updates.install()
      setPhase(step)
    } catch (err) {
      setError(errorMessage(err))
      setPhase('idle')
    }
  }

  return (
    <Context.Provider value={{ info, phase, percent, error, check, install }}>{children}</Context.Provider>
  )
}

export function useUpdate(): UpdateState {
  const value = useContext(Context)
  if (!value) throw new Error('useUpdate fuera de UpdateProvider')
  return value
}
