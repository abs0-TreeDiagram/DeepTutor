'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { requestJson } from '@/shared/api/client'
import type { Forest, Submit, Translate } from './forest'

export function useForestText() {
  const { i18n } = useTranslation()
  const chinese = i18n?.language?.startsWith('zh')
  return useCallback<Translate>((zh, en) => (chinese ? zh : en), [chinese])
}

const endpoint = '/api/memory/forest'

export function useForest() {
  const [data, setData] = useState<Forest | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)

  const reload = useCallback(async () => {
    if (pending.current) return
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setError('')
    try {
      const state = await requestJson<Forest>(endpoint, {
        cache: 'no-store',
        signal: request.signal,
      })
      if (!request.signal.aborted) setData(state)
    } catch (e) {
      if (!request.signal.aborted) setError(String(e))
    } finally {
      if (pending.current === request) {
        pending.current = null
        setBusy(false)
      }
    }
  }, [])

  useEffect(() => {
    void reload()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [reload])

  const submit = useCallback<Submit>(
    async command => {
      if (!data || pending.current) return null
      const request = new AbortController()
      pending.current = request
      setBusy(true)
      setError('')
      try {
        const next = await requestJson<Forest>(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: data.revision, ...command }),
          signal: request.signal,
        })
        if (request.signal.aborted) return null
        setData(next)
        return next
      } catch (e) {
        if (!request.signal.aborted) setError(String(e))
        return null
      } finally {
        if (pending.current === request) {
          pending.current = null
          setBusy(false)
        }
      }
    },
    [data]
  )

  return { data, busy, error, reload, submit }
}

export type ForestStore = ReturnType<typeof useForest>
