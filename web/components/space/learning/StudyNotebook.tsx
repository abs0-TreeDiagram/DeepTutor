'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DraftTextarea } from '@/components/common/DraftTextarea'
import Image from 'next/image'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { NotebookPen, Plus, Search, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import { masterySessionRoute } from '@/lib/learning-routes'
import {
  locationOf,
  newNote,
  noteGroups,
  notesApi,
  quoteText,
  type StudyCourse,
  type StudyLibrary,
  type StudyNote,
  type StudyStyle,
} from '@/lib/study-notes'
import './study-notes.css'

const ALL = '*'
function inkOptions(t: (key: string) => string): [StudyStyle, string][] {
  return [
    ['yellow', t('studyNotes.yellow')],
    ['green', t('studyNotes.green')],
    ['blue', t('studyNotes.blue')],
    ['underline', t('Underline')],
    ['plain', t('studyNotes.plain')],
  ]
}

export function useNotebook(session = '', courseId = ALL, pointId = ALL) {
  const { t } = useTranslation()
  const [entries, setEntries] = useState<StudyNote[]>([])
  const [catalog, setCatalog] = useState<StudyCourse[]>([])
  const [open, setOpen] = useState(false)
  const [pinned, pin] = useState<{ course: string; point: string } | null>(null)
  const scope = useMemo(
    () => pinned ?? { course: courseId, point: pointId },
    [pinned, courseId, pointId]
  )
  function setScope(next: { course: string; point: string }) {
    pin(next.course === courseId && next.point === pointId ? null : next)
  }
  const [draft, setDraft] = useState<StudyNote | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const request = useRef(0)
  const cancelRequests = useCallback(() => {
    request.current++
  }, [])

  const refresh = useCallback(async () => {
    if (!open && !session) return
    const version = ++request.current
    try {
      const data = await notesApi<StudyLibrary>(
        open ? '' : '?' + new URLSearchParams({ session }).toString()
      )
      if (version !== request.current) return
      setEntries(data.entries)
      if (data.catalog) setCatalog(data.catalog)
      setError('')
    } catch (e) {
      if (version === request.current)
        setError(e instanceof Error ? e.message : t('studyNotes.error'))
    }
  }, [open, session, t])

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      cancelRequests()
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, cancelRequests])

  function show(course = ALL, point = ALL, note?: StudyNote) {
    if (draft && !confirm(t('studyNotes.discard'))) return
    setDraft(note ?? null)
    setScope({ course, point })
    setOpen(true)
  }

  function close() {
    if (busy || (draft && !confirm(t('studyNotes.discard')))) return
    setOpen(false)
    setDraft(null)
  }

  async function commit(note: StudyNote, remove = false) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const saved = remove
        ? await notesApi<null>('/' + note.id + '?updated=' + note.updated, 'DELETE')
        : await notesApi<StudyNote>('', 'POST', note)
      request.current++
      setEntries(current => [
        ...(!remove && saved ? [saved] : []),
        ...current.filter(n => n.id !== note.id),
      ])
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : t('studyNotes.error'))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return {
    entries,
    catalog,
    scope,
    setScope,
    open,
    show,
    close,
    draft,
    setDraft,
    refresh,
    error,
    setError,
    busy,
    commit,
  }
}
type Notebook = ReturnType<typeof useNotebook>

function Assignment({
  catalog,
  course,
  point,
  onChange,
  filter = false,
}: {
  catalog: StudyCourse[]
  course: string
  point: string
  filter?: boolean
  onChange: (course: string, point: string) => void
}) {
  const { t } = useTranslation()
  const current = catalog.find(c => c.id === course)
  return (
    <div className="sn-assign">
      <select
        aria-label={t('studyNotes.course')}
        value={course}
        onChange={e => onChange(e.target.value, filter ? ALL : '')}
      >
        {filter && <option value={ALL}>{t('studyNotes.allCourses')}</option>}
        <option value="">{t('studyNotes.independent')}</option>
        {catalog.map(c => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {current && (
        <select
          aria-label={t('studyNotes.point')}
          value={point}
          onChange={e => onChange(course, e.target.value)}
        >
          {filter && <option value={ALL}>{t('studyNotes.allChapters')}</option>}
          <option value="">{t('studyNotes.unassigned')}</option>
          {current.points.map(p => (
            <option key={p.id} value={p.id}>
              {p.module} / {p.name}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

function Text({ value }: { value: string }) {
  return (
    <MarkdownRenderer
      content={value}
      allowHtml={false}
      enableImages={false}
      enableMermaid={false}
      variant="compact"
    />
  )
}

function NoteContent({ note }: { note: StudyNote }) {
  const { t } = useTranslation()
  return (
    <>
      {note.quote && (
        <blockquote data-ink={note.style}>
          <Text value={note.markdown || note.quote} />
        </blockquote>
      )}
      {note.body && <Text value={note.body} />}
      {note.image && (
        <Image
          unoptimized
          width={1000}
          height={750}
          src={'data:image/jpeg;base64,' + note.image}
          alt={t('studyNotes.sketch')}
        />
      )}
    </>
  )
}

function Editor({ book, note }: { book: Notebook; note: StudyNote }) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState(false)
  const update = (patch: Partial<StudyNote>) => book.setDraft({ ...note, ...patch })
  const valid = note.quote || note.image || note.body.trim() || note.title.trim()
  return (
    <form
      className="sn-edit"
      onSubmit={async event => {
        event.preventDefault()
        if (!valid || book.busy || !(await book.commit(note))) return
        book.setScope({ course: note.course, point: note.point })
        book.setDraft(null)
      }}
    >
      <Assignment
        catalog={book.catalog}
        course={note.course}
        point={note.point}
        onChange={(course, point) => update({ course, point })}
      />
      <input
        className="sn-title"
        value={note.title}
        maxLength={256}
        placeholder={t('studyNotes.optionalTitle')}
        aria-label={t('Title')}
        onChange={e => update({ title: e.target.value })}
      />
      {note.quote && (
        <div className="sn-row">
          {inkOptions(t).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={note.style === key}
              data-ink={key}
              onClick={() => update({ style: key })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="sn-scroll">
        <NoteContent note={preview ? note : { ...note, body: '' }} />
        {!preview && (
          <DraftTextarea
            autoFocus
            value={note.body}
            aria-label={t('studyNotes.body')}
            maxLength={200000}
            onChange={e => update({ body: e.target.value })}
            placeholder={note.quote ? t('studyNotes.commentHint') : t('studyNotes.bodyHint')}
          />
        )}
      </div>
      <div className="sn-row">
        <button type="button" onClick={() => setPreview(!preview)}>
          {preview ? t('studyNotes.resume') : t('Preview')}
        </button>
        <span className="flex-1" />
        <button type="button" disabled={book.busy} onClick={() => book.setDraft(null)}>
          {t('Cancel')}
        </button>
        <button className="sn-primary" type="submit" disabled={book.busy || !valid}>
          {t('Save')}
        </button>
      </div>
    </form>
  )
}

export function NotebookPanel({
  book,
  onJump,
  onQuote,
}: {
  book: Notebook
  onJump?: (note: StudyNote) => void
  onQuote?: (text: string) => void
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const { catalog, entries, scope, draft, close } = book
  const [search, setSearch] = useState('')
  const [tab, setTab] = useState(0)
  const [inserting, setInserting] = useState('')
  const [target, setTarget] = useState('')
  const filtered = useMemo(
    () =>
      noteGroups(
        entries.filter(
          n =>
            (scope.course === ALL || n.course === scope.course) &&
            (scope.point === ALL || n.point === scope.point) &&
            (!tab || (tab === 1 ? !n.quote : n.quote)) &&
            [n.title, n.body, n.quote, n.origin, ...locationOf(n, catalog)]
              .join('\n')
              .toLowerCase()
              .includes(search.trim().toLowerCase())
        ),
        catalog
      ),
    [entries, catalog, scope, search, tab]
  )
  useEffect(() => {
    if (!draft) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [draft])
  const create = () => {
    setTab(0)
    setSearch('')
    book.setDraft(
      newNote(scope.course === ALL ? '' : scope.course, scope.point === ALL ? '' : scope.point)
    )
  }

  return (
    <aside className="dt-study-notes" aria-label={t('studyNotes.label')}>
      <div className="sn-row">
        <NotebookPen size={18} />
        <strong>
          {draft
            ? draft.quote
              ? t('studyNotes.annotation')
              : t('studyNotes.edit')
            : t('studyNotes.heading')}
        </strong>
        <span className="flex-1" />
        {!draft && (
          <button className="sn-primary" onClick={create}>
            <Plus size={14} />
            {t('studyNotes.new')}
          </button>
        )}
        <button onClick={close} aria-label={t('studyNotes.close')}>
          <X size={17} />
        </button>
      </div>
      {book.error && (
        <div role="alert" className="sn-row text-red-600">
          {book.error}
          <button onClick={() => void book.refresh()}>{t('Refresh')}</button>
        </div>
      )}
      {draft ? (
        <Editor book={book} note={draft} />
      ) : (
        <>
          <label className="sn-search">
            <Search size={15} />
            <input
              type="search"
              placeholder={t('studyNotes.search')}
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </label>
          <Assignment
            filter
            catalog={catalog}
            {...scope}
            onChange={(course, point) => book.setScope({ course, point })}
          />
          <div className="sn-row">
            {[t('All'), t('studyNotes.mine'), t('studyNotes.marks')].map((label, i) => (
              <button key={i} aria-pressed={tab === i} onClick={() => setTab(i)}>
                {label}
              </button>
            ))}
          </div>
          <div className="sn-scroll">
            {!filtered.length && (
              <div className="sn-empty">
                {search ? t('studyNotes.noMatches') : t('studyNotes.empty')}
              </div>
            )}
            {filtered.map(([key, group]) => (
              <section key={key}>
                <h3>{group.label.join(' / ')}</h3>
                {group.entries.map(n => (
                  <article key={n.id}>
                    {n.title && <strong>{n.title}</strong>}
                    <NoteContent note={n} />
                    <small>
                      {n.origin &&
                        n.origin !== group.label.join(' / ') &&
                        t('studyNotes.original') + n.origin + ' · '}
                      {new Date(n.created).toLocaleString()}
                    </small>
                    <div className="sn-row">
                      {n.message && (
                        <button
                          onClick={() => {
                            if (onJump) onJump(n)
                            else
                              router.push(
                                masterySessionRoute(n.sourceCourse, n.session) + '#note-' + n.id
                              )
                          }}
                        >
                          {t('studyNotes.jump')}
                        </button>
                      )}
                      {n.quote && !n.message && <small>{t('studyNotes.detached')}</small>}
                      {onQuote && quoteText(n) && (
                        <button onClick={() => onQuote(quoteText(n))}>
                          {t('studyNotes.quote')}
                        </button>
                      )}
                      {n.quote && (
                        <button
                          onClick={() => {
                            setInserting(inserting === n.id ? '' : n.id)
                            setTarget('')
                          }}
                        >
                          {t('studyNotes.insert')}
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setSearch('')
                          setTab(0)
                          book.setDraft(n)
                        }}
                      >
                        {t('Edit')}
                      </button>
                      <button
                        className="sn-danger"
                        disabled={book.busy}
                        onClick={() => {
                          if (confirm(n.quote ? t('studyNotes.remove') : t('studyNotes.delete')))
                            void book.commit(n, true)
                        }}
                      >
                        {t('Delete')}
                      </button>
                    </div>
                    {inserting === n.id && (
                      <div className="sn-row">
                        <select
                          value={target}
                          onChange={e => setTarget(e.target.value)}
                          aria-label={t('studyNotes.target')}
                        >
                          <option value="">{t('studyNotes.create')}</option>
                          {entries
                            .filter(m => !m.quote)
                            .map(m => (
                              <option key={m.id} value={m.id}>
                                {locationOf(m, catalog).join(' / ')} ·{' '}
                                {m.title || m.body.slice(0, 24) || t('studyNotes.drawing')}
                              </option>
                            ))}
                        </select>
                        <button
                          onClick={() => {
                            const base =
                              entries.find(m => m.id === target) ?? newNote(n.course, n.point)
                            const copied = (n.markdown || n.quote)
                              .split('\n')
                              .map(l => '> ' + l)
                              .join('\n')
                            book.setDraft({
                              ...base,
                              body: [base.body, copied, n.origin && '— ' + n.origin, n.body]
                                .filter(Boolean)
                                .join('\n\n'),
                            })
                            setTab(0)
                            setSearch('')
                            setInserting('')
                          }}
                        >
                          {t('studyNotes.copy')}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </section>
            ))}
          </div>
        </>
      )}
    </aside>
  )
}

export function NotebookButton({ course, point }: { course?: string; point?: string | null }) {
  const { t } = useTranslation()
  const book = useNotebook()
  const panel = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (book.open) panel.current?.showModal()
  }, [book.open])
  return (
    <>
      <button
        type="button"
        className="dt-quiet-button inline-flex items-center gap-1.5 text-sm"
        onClick={() => book.show(course, point || ALL)}
      >
        <NotebookPen size={16} />
        {course ? t('studyNotes.courseNotes') : t('studyNotes.all')}
      </button>
      {book.open &&
        createPortal(
          <dialog
            ref={panel}
            className="sn-dialog"
            onCancel={event => {
              event.preventDefault()
              book.close()
            }}
          >
            <NotebookPanel book={book} />
          </dialog>,
          document.body
        )}
    </>
  )
}
