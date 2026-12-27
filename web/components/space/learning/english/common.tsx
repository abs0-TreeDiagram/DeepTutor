import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Trash2, X } from 'lucide-react'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import { useModalDialog } from '@/hooks/useModalDialog'
import type { Article, Command, Result, Shelf } from '@/lib/english'
import { ConfirmDialog } from '../ConfirmDialog'
import css from './workspace.module.css'

export type Study = {
  shelf: Shelf
  pending: Command['action'] | 'read' | 'load' | null
  run: (command: Command) => Promise<Result | undefined>
  openArticle: (id: string) => void
}
export const kindLabels: Record<Article['kind'], string> = {
  original: '原文',
  pasted: '手动导入',
  edited: '校订稿',
  generated: 'AI 创作',
  sample: '示例',
}
export function date(at: number, time = false) {
  return new Date(at * 1000).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
  })
}

export function Reply({ children }: { children: string }) {
  return (
    <div className="min-w-0 text-sm leading-7">
      <MarkdownRenderer
        content={children}
        allowHtml={false}
        enableImages={false}
        enableMermaid={false}
      />
    </div>
  )
}

export function SourceLink({ url }: { url: string }) {
  if (!/^https?:\/\//i.test(url)) return null
  return (
    <a
      href={url}
      rel="noopener noreferrer"
      target="_blank"
      className="inline-flex items-center gap-1 hover:underline"
    >
      查看来源
      <ArrowUpRight size={13} />
    </a>
  )
}

export function Remove({
  label,
  description,
  busy,
  onRemove,
}: {
  label: string
  description: string
  busy: boolean
  onRemove: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        type="button"
        aria-label={label}
        className={css.icon}
        ref={button}
        disabled={busy}
        onClick={() => setConfirm(true)}
      >
        <Trash2 size={15} />
      </button>
      {confirm &&
        createPortal(
          <ConfirmDialog
            title={label}
            description={description}
            busy={busy}
            destructive
            returnFocusRef={button}
            confirmLabel="删除"
            cancelLabel="取消"
            onClose={() => setConfirm(false)}
            onConfirm={() => {
              setConfirm(false)
              onRemove()
            }}
          />,
          document.body
        )}
    </>
  )
}

export function Modal({
  title,
  close,
  busy,
  children,
}: {
  title: string
  close: () => void
  busy: boolean
  children: ReactNode
}) {
  const ref = useModalDialog(close, busy)
  return createPortal(
    <div className={css.space + ' ' + css.overlay}>
      <div
        ref={ref}
        tabIndex={-1}
        className={css.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            type="button"
            aria-label="关闭"
            className={css.icon}
            disabled={busy}
            onClick={close}
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  )
}
