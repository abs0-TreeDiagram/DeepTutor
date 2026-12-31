'use client'

import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, Loader2, Sigma, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Tooltip from '@/shared/ui/Tooltip'
import { notify } from '@/lib/notifications'
import { readKey } from '@/lib/read-range-api'
import { notationRequest, type NotationStore, type SymbolEntry } from './notation-store'

type SwitchProps = {
  session?: string | null
  draft?: boolean
  onDraft?: (enabled: boolean) => void
}

export function NotationSwitch({ session, draft, onDraft }: SwitchProps) {
  const { t } = useTranslation()
  const key = session ? readKey(session) : ''
  const [setting, set] = useState<{ key: string; enabled: boolean }>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [retry, reload] = useState(0)
  const enabled = session ? setting?.key === key && setting.enabled : Boolean(draft)
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    void notationRequest<{ enabled: boolean }>(
      session,
      '/notation',
      'GET',
      undefined,
      controller.signal
    )
      .then(data => {
        if (controller.signal.aborted) return
        set({ key, enabled: data.enabled })
        setFailed('')
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(key)
      })
    return () => controller.abort()
  }, [session, key, retry])
  async function toggle() {
    if (!session) return onDraft?.(!enabled)
    if (failed === key) {
      setFailed('')
      set(undefined)
      reload(n => n + 1)
      return
    }
    setBusy(true)
    try {
      const result = await notationRequest<{ enabled: boolean }>(session, '/notation', 'PUT', {
        enabled: !enabled,
      })
      set({ key, enabled: result.enabled })
    } catch {
      notify(t('notation.settingError'), { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const unavailable = session && failed === key
  const label = unavailable ? t('notation.reload') : t('notation.toggle')
  return (
    <Tooltip label={label} side="top">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={label}
        className={
          'inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[13px] ' +
          (enabled
            ? 'bg-[var(--primary)]/10 text-[var(--primary)]'
            : 'text-[var(--muted-foreground)] hover:bg-[var(--muted)]/50')
        }
        disabled={busy || (session ? !unavailable && setting?.key !== key : !onDraft)}
        onClick={() => void toggle()}
      >
        <span className="font-serif text-base" aria-hidden="true">
          𝒩
        </span>
        <span className="hidden xl:inline">Notation</span>
        {unavailable && <span>!</span>}
      </button>
    </Tooltip>
  )
}

type Props = { store: NotationStore; id: number }

function useTable({ store, id }: Props) {
  return useSyncExternalStore(
    useCallback(fn => store.watch(id, fn), [id, store]),
    () => store.get(id),
    () => undefined
  )
}

export const NotationAction = memo(function NotationAction({ store, id }: Props) {
  const table = useTable({ store, id })
  const [busy, setBusy] = useState(false)
  const { t } = useTranslation()
  if (table && table.state !== 'failed') return null
  const start = async () => {
    setBusy(true)
    try {
      const item = await store.write(id)
      if (item?.state === 'empty') notify(t('notation.empty'))
    } catch {
      notify(t('notation.requestError'), { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Tooltip label={t('notation.generate')} side="top">
      <button
        type="button"
        aria-label={t('notation.generate')}
        disabled={busy}
        onClick={() => void start()}
        className="inline-flex items-center rounded-md p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)]/50"
      >
        <Sigma size={15} strokeWidth={1.6} />
      </button>
    </Tooltip>
  )
})

// Render math on expansion only. Everything else is plain text, including
// any Markdown links or image syntax returned by the background model.
function MathSymbol({ value }: { value: string }) {
  const node = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let live = true
    void import('katex')
      .then(({ default: katex }) => {
        if (!node.current || !live) return
        katex.render(value, node.current, {
          trust: false,
          throwOnError: false,
          maxExpand: 120,
          maxSize: 10,
          strict: 'ignore',
        })
      })
      .catch(() => {
        if (live && node.current) node.current.textContent = value
      })
    return () => {
      live = false
    }
  }, [value])
  return <span ref={node} />
}

function TextWithMath({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\$[^$\n]+\$)/g)
        .map((part, i) => (i % 2 ? <MathSymbol key={i} value={part.slice(1, -1)} /> : part))}
    </>
  )
}

const fields = ['symbol', 'meaning', 'note'] as const

export const NotationPanel = memo(function NotationPanel({
  store,
  id,
  readOnly,
}: Props & { readOnly: boolean }) {
  const table = useTable({ store, id })
  const [open, show] = useState(false)
  const [draft, edit] = useState<{ revision: string; rows: SymbolEntry[] }>()
  const [busy, setBusy] = useState(false)
  const { t } = useTranslation()
  if (!table || table.state === 'empty') return null
  const rows = draft?.rows ?? table.rows ?? []
  const pending = table.state === 'pending'
  const failed = table.state === 'failed'
  const save = async () => {
    if (!draft || busy) return
    setBusy(true)
    try {
      if (await store.write(id, draft)) edit(undefined)
    } catch (e) {
      notify(t((e as Error).message === '409' ? 'notation.conflict' : 'notation.editError'), {
        tone: 'error',
      })
    } finally {
      setBusy(false)
    }
  }
  const click = async () => {
    if (!failed) return show(!open)
    try {
      await store.write(id)
    } catch {
      notify(t('notation.requestError'), { tone: 'error' })
    }
  }
  const button =
    'rounded-md px-2 py-1 text-xs text-[var(--primary)] hover:bg-[var(--muted)] disabled:opacity-40'
  return (
    <div className="mb-2 w-full min-w-0 text-sm" data-notation={table.state}>
      <button
        className="inline-flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-[13px] text-[var(--muted-foreground)] hover:bg-[var(--muted)]/60"
        type="button"
        onClick={() => void click()}
        disabled={pending || (failed && readOnly)}
        aria-expanded={open}
      >
        {pending ? (
          <Loader2 className="animate-spin" size={14} />
        ) : open ? (
          <ChevronDown size={14} />
        ) : (
          <ChevronRight size={14} />
        )}
        <span className="font-serif text-base" aria-hidden="true">
          𝒩
        </span>
        {pending
          ? t('notation.pending')
          : failed
            ? t(readOnly ? 'notation.requestError' : 'notation.retry')
            : t('Notation') + ' · ' + rows.length}
      </button>
      {open && !failed && !pending && (
        <div className="mt-1 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--background)]">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-[var(--muted)]/50">
              <tr>
                {fields.map(key => (
                  <th key={key} scope="col" className="px-3 py-2 font-medium">
                    {t('notation.' + key)}
                  </th>
                ))}
                {draft && <th aria-label={t('Delete')} />}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-t border-[var(--border)] align-top">
                  {fields.map(key => (
                    <td key={key} className="min-w-24 break-words px-3 py-2">
                      {draft ? (
                        <textarea
                          rows={2}
                          value={row[key]}
                          disabled={busy}
                          aria-label={t('notation.' + key) + ' ' + (i + 1)}
                          maxLength={key === 'symbol' ? 160 : 480}
                          className="w-full min-w-24 rounded border border-[var(--border)] bg-[var(--background)] p-1"
                          onChange={event =>
                            edit({
                              ...draft,
                              rows: rows.map((x, j) =>
                                j === i ? { ...x, [key]: event.target.value } : x
                              ),
                            })
                          }
                        />
                      ) : key === 'symbol' ? (
                        <MathSymbol value={row.symbol.replace(/^\$+|\$+$/g, '')} />
                      ) : (
                        <TextWithMath text={row[key]} />
                      )}
                    </td>
                  ))}
                  {draft && (
                    <td>
                      <button
                        type="button"
                        aria-label={t('Delete') + ' ' + (i + 1)}
                        className={button}
                        disabled={rows.length === 1 || busy}
                        onClick={() => edit({ ...draft, rows: rows.filter((_, j) => j !== i) })}
                      >
                        <X size={14} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!readOnly && (
            <div className="flex justify-end gap-1 px-2 py-1">
              {draft ? (
                <>
                  <button
                    type="button"
                    className={button}
                    disabled={busy || rows.length >= 48}
                    onClick={() =>
                      edit({ ...draft, rows: [...rows, { symbol: '', meaning: '', note: '' }] })
                    }
                  >
                    {t('notation.add')}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => edit(undefined)}
                  >
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    className={button}
                    onClick={() => void save()}
                    disabled={busy || rows.some(x => !x.symbol.trim() || !x.meaning.trim())}
                  >
                    {t('Save')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={button}
                  onClick={() => edit({ revision: table.revision!, rows })}
                >
                  {t('notation.correct')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
})
