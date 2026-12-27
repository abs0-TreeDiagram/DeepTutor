import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notify } from '@/lib/notifications'
import {
  getReadRanges,
  putReadRanges,
  readKey,
  type ReadRanges,
  type ReadRange,
} from '@/lib/read-range-api'

type State = {
  key: string
  supportsTurnRanges: boolean
  saved: ReadRanges
  shown: ReadRanges
}

export function useReadRanges(session?: string | null) {
  const { t } = useTranslation()
  const key = session ? readKey(session) : ''
  const [state, set] = useState<State>()
  const [retry, reload] = useState(0)
  const [failed, setFailed] = useState('')
  if (state && state.key !== key) set(undefined)

  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    getReadRanges(session, controller.signal).then(
      ({ messages, supportsTurnRanges }) => {
        if (!controller.signal.aborted) {
          set({ key, supportsTurnRanges, saved: messages, shown: messages })
          setFailed('')
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(key)
      }
    )
    return () => controller.abort()
  }, [key, session, retry])

  const commit = useCallback(
    (id: string, ranges: ReadRange[]) => {
      if (!session) return
      if (ranges.length > 64 || ranges.reduce((sum, r) => sum + r.quote.length, 0) > 120000) {
        notify(t('readMarks.limit'), { tone: 'error' })
        return
      }
      set(prev => (prev?.key === key ? { ...prev, shown: { ...prev.shown, [id]: ranges } } : prev))
      void putReadRanges(session, id, ranges).then(
        () =>
          set(prev =>
            prev?.key === key ? { ...prev, saved: { ...prev.saved, [id]: ranges } } : prev
          ),
        () => {
          // A failed earlier write must not roll back a later gesture.
          set(prev =>
            prev?.key === key && prev.shown[id] === ranges
              ? { ...prev, shown: { ...prev.shown, [id]: prev.saved[id] ?? [] } }
              : prev
          )
          notify(t('readMarks.saveError'), { tone: 'error' })
        }
      )
    },
    [session, key, t]
  )

  return {
    key,
    supportsTurnRanges: state?.key === key && state.supportsTurnRanges,
    marks: state?.key === key ? state.shown : null,
    commit,
    retry: failed === key && key ? () => reload(n => n + 1) : undefined,
  }
}
