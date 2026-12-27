import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Download, FilePlus2, Trash2, X } from 'lucide-react'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import type { ProjectAction, ProjectState, ProjectVersion } from '@/lib/mastery-projects'

const button =
  'inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--accent)] disabled:opacity-50'
const primary =
  'inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-2.5 py-1.5 text-xs font-medium text-[var(--primary-foreground)] disabled:opacity-50'
const subtle = 'text-xs leading-5 text-[var(--muted-foreground)]'

export function ProjectFiles({
  state,
  busy,
  onAttach,
  onUpdate,
  onUpload,
  onDownload,
}: {
  state: ProjectState
  busy: boolean
  onAttach: (version: ProjectVersion, grade: boolean) => void
  onUpdate: (action: ProjectAction) => void
  onUpload: (name: string, files: File[]) => Promise<boolean>
  onDownload: (version: ProjectVersion, index: number) => void
}) {
  const { i18n } = useTranslation()
  const zh = !!i18n?.language?.startsWith('zh')
  const tr = (cn: string, en: string) => (zh ? cn : en)
  const picker = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [name, setName] = useState('')
  const readOnly = state.removed || state.archived
  const active = !readOnly && !state.closed
  const exceedsLimit = files.length > 10 || files.reduce((n, f) => n + f.size, 0) > 32 * 1024 ** 2
  const versions = [...state.versions].sort((a, b) => b.created_at - a.created_at)
  const selected = versions.find(v => v.id === state.review_version_id)

  async function upload() {
    if (await onUpload(name, files)) {
      setFiles([])
      setName('')
    }
  }

  function remove(version: ProjectVersion) {
    if (window.confirm(tr('确认删除成果版本', 'Delete version ') + '“' + version.name + '”？')) {
      onUpdate({ action: 'delete', version_id: version.id })
    }
  }

  function confirmMastery(version: ProjectVersion) {
    if (
      !selected ||
      window.confirm(
        tr('将复习依据改为', 'Switch the review version to ') + '“' + version.name + '”？'
      )
    ) {
      onUpdate({ action: 'master', version_id: version.id })
    }
  }

  return (
    <div className="space-y-4">
      <p className={subtle}>
        {tr(
          '可以只讨论。暂存的文件仅在附上讨论或提交评分时交给导师。',
          'Discussion is enough. The tutor sees staged files only when attached or submitted for grading.'
        )}
      </p>
      {state.reviewable && !readOnly && (
        <div className="rounded-lg bg-[var(--primary)]/5 p-3 text-xs leading-5">
          {state.mastered ? (
            <>
              <p className="break-words font-medium">
                {tr('已确认掌握', 'Mastery confirmed')} · {selected?.name}
              </p>
              <p className={subtle}>
                {selected?.anchor_count === 0
                  ? tr(
                      '此版暂无可靠考点，复习已暂停。',
                      'No verified material. Reviews are paused.'
                    )
                  : tr(
                      '主对话只复习此版本中已核实的内容。暂存新稿不会替换复习版本。',
                      'Main chat reviews only verified material from this version. Uploading a draft does not change it.'
                    )}
              </p>
              <button
                type="button"
                className="mt-2 text-[var(--primary)] hover:underline disabled:opacity-50"
                disabled={busy}
                onClick={() => onUpdate({ action: 'revoke' })}
              >
                {tr('撤销掌握并停止复习', 'Revoke mastery and stop reviews')}
              </button>
            </>
          ) : (
            tr(
              '评分后可选定一个版本，亲自确认掌握并安排复习。分数仅供参考。',
              'Choose a graded version to confirm mastery and schedule reviews. No minimum score is required.'
            )
          )}
        </div>
      )}
      {active && (
        <fieldset className="space-y-2" disabled={busy}>
          <input
            ref={picker}
            multiple
            type="file"
            className="hidden"
            aria-label={tr('选择成果文件', 'Select project files')}
            onChange={event => {
              setFiles([...files, ...Array.from(event.target.files ?? [])])
              event.target.value = ''
            }}
          />
          <button type="button" className={button} onClick={() => picker.current?.click()}>
            <FilePlus2 className="size-3.5" />
            {files.length ? tr('追加文件', 'Add files') : tr('选择文件', 'Choose files')}
          </button>
          {files.length > 0 && (
            <>
              {files.map((file, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate" title={file.name}>
                    {file.name}
                  </span>
                  <button
                    type="button"
                    aria-label={tr('移除 ', 'Remove ') + file.name}
                    onClick={() => setFiles(files.filter((_, index) => index !== i))}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
              <input
                type="text"
                value={name}
                maxLength={120}
                onChange={e => setName(e.target.value)}
                className="block w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                aria-label={tr('版本名', 'Version name')}
                placeholder={tr('版本名（可选）', 'Version name (optional)')}
              />
              {exceedsLimit && (
                <p role="alert" className="text-xs text-red-600">
                  {tr(
                    '每版至多 10 个文件，合计不超过 32 MiB。',
                    'Up to 10 files and 32 MiB per version.'
                  )}
                </p>
              )}
              <button
                type="button"
                className={primary}
                disabled={exceedsLimit}
                onClick={() => void upload()}
              >
                {tr('暂存为新版本', 'Stage new version')}
              </button>
            </>
          )}
        </fieldset>
      )}
      {versions.map((version, index) => {
        const graded = version.score != null
        const current = state.review_version_id === version.id
        return (
          <article key={version.id} className="space-y-2 border-t border-[var(--border)] pt-4">
            <header className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="break-words text-sm font-medium">
                  <span className="mr-2 text-xs text-[var(--muted-foreground)]">
                    v{versions.length - index}
                  </span>
                  {version.name}
                </h3>
                <time className={subtle}>
                  {new Date(version.created_at * 1000).toLocaleString()}
                </time>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  className="rounded-md p-1 text-[var(--muted-foreground)] hover:bg-red-500/10 hover:text-red-600"
                  aria-label={tr('删除版本 ', 'Delete version ') + version.name}
                  disabled={busy || current}
                  onClick={() => remove(version)}
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </header>
            {current && !readOnly && (
              <p className={subtle}>
                {tr(
                  '删除此版前，请先撤销掌握或改用其他已评分版本。',
                  'Before deleting, revoke mastery or select another graded version.'
                )}
              </p>
            )}
            {version.files.map((file, i) => (
              <button
                key={i}
                type="button"
                className="flex w-full items-center gap-2 text-left text-xs text-[var(--muted-foreground)] hover:text-[var(--primary)]"
                title={file.name}
                onClick={() => onDownload(version, i)}
              >
                <Download className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                <span>{Math.ceil(file.size / 1024) + ' KiB'}</span>
              </button>
            ))}
            {graded && (
              <details className="rounded-lg bg-[var(--muted)] p-2 text-xs leading-5">
                <summary className="cursor-pointer font-medium">
                  {tr('导师评分', 'Score')} · {version.score}
                </summary>
                <MarkdownRenderer
                  content={version.feedback}
                  allowHtml={false}
                  enableImages={false}
                  enableMermaid={false}
                  variant="compact"
                />
              </details>
            )}
            {!current && state.reviewable && graded && version.anchor_count === 0 && (
              <p className={subtle}>
                {tr(
                  '本版暂缺可靠考点，确认掌握后将暂停复习。',
                  'This version has no verified material. Reviews will be paused.'
                )}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {active && (
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  onClick={() => onAttach(version, false)}
                >
                  {tr('附上讨论', 'Attach for discussion')}
                </button>
              )}
              {active && !graded && (
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  onClick={() => onAttach(version, true)}
                >
                  {tr('申请评分', 'Request grading')}
                </button>
              )}
              {!readOnly &&
                state.reviewable &&
                graded &&
                (current ? (
                  <span className="inline-flex items-center gap-1 text-xs text-[var(--primary)]">
                    <Check className="size-3.5" />
                    {tr('复习版本', 'Review version')}
                  </span>
                ) : (
                  <button
                    className={primary}
                    type="button"
                    disabled={busy}
                    onClick={() => confirmMastery(version)}
                  >
                    {state.mastered
                      ? tr('改用此版复习', 'Switch review version')
                      : tr('按此版确认掌握', 'Confirm mastery with this version')}
                  </button>
                ))}
            </div>
          </article>
        )
      })}
    </div>
  )
}
