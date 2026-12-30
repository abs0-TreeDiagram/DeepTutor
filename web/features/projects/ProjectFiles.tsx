import { useState } from 'react'
import {
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Trash2,
  Upload,
} from 'lucide-react'
import { api, stamp, upload, type Overview, type Project, type ProjectFile } from './api'
import type { Save } from './Editors'
import s from './projects.module.css'

type Open = (file: ProjectFile) => void
type View = {
  data: Overview
  project?: Project
  openFile: Open
  addFile: (folder: string) => void
  addFolder: (folder: string) => void
  move: Open
  removeFolder: (folder: string) => void
  busy: boolean
  save: Save
}
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

function FileRow({
  file,
  showPath,
  openFile,
  move,
  subtitle,
}: {
  file: ProjectFile
  showPath?: boolean
  openFile: Open
  move?: Open
  subtitle?: string
}) {
  const label = showPath ? file.name : leaf(file.name)
  const kind = subtitle || (file.kind === 'tracking' ? '进度' : file.kind === 'draft' ? '成果' : '')
  return (
    <div className={s.fileRow}>
      <button className={s.file} onClick={() => openFile(file)}>
        <FileText size={16} />
        <span>{label}</span>
        <small>
          {kind && kind + ' · '}v{file.version} · {stamp(file.updated)}
        </small>
      </button>
      {move && (
        <button
          aria-label={'移动或重命名 ' + label}
          title="移动或重命名"
          onClick={() => move(file)}
        >
          <FolderInput size={15} />
        </button>
      )}
    </div>
  )
}

export function ProjectFiles({
  data,
  project,
  openFile,
  addFile,
  addFolder,
  move,
  removeFolder,
  busy,
  save,
}: View) {
  const [current, setCurrent] = useState('')
  const id = project?.id ?? null
  const editable = !data.archived && !project?.archived
  const folders = (data.folders ?? []).filter(f => f.project === id).map(f => f.name)
  const folder = current && folders.includes(current) ? current : ''
  const parts = folder ? folder.split('/') : []
  const files = data.files.filter(f => !f.archived && f.project === id && parent(f.name) === folder)
  const subfolders = folders
    .filter(f => parent(f) === folder)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const empty = !files.length && !subfolders.length
  return (
    <section className={s.card}>
      <div className={s.row}>
        <h2>{project ? '项目文件' : '共享文件'}</h2>
        {editable && (
          <div className={s.actions}>
            {project && (
              <button onClick={() => addFolder(folder)} disabled={busy}>
                <FolderPlus size={15} />
                新建文件夹
              </button>
            )}
            <button onClick={() => addFile(folder)} disabled={busy}>
              <FilePlus2 size={15} />
              新建文档
            </button>
            <label className={s.upload}>
              <Upload size={15} />
              导入文件
              <input
                type="file"
                disabled={busy}
                onChange={e => {
                  const file = e.target.files?.[0]
                  if (file)
                    void save(async () => {
                      await upload(file, id, undefined, folder)
                    })
                  e.target.value = ''
                }}
              />
            </label>
          </div>
        )}
      </div>
      {project && (
        <nav className={s.breadcrumbs} aria-label="当前文件夹">
          <button onClick={() => setCurrent('')} aria-current={!folder ? 'page' : undefined}>
            <Folder size={15} />
            {project.name}
          </button>
          {parts.map((part, index) => (
            <span className={s.actions} key={index}>
              <ChevronRight size={13} />
              <button
                onClick={() => setCurrent(parts.slice(0, index + 1).join('/'))}
                aria-current={index === parts.length - 1 ? 'page' : undefined}
              >
                {part}
              </button>
            </span>
          ))}
        </nav>
      )}
      <div>
        {subfolders.map(path => (
          <div className={s.fileRow} key={path}>
            <button className={s.file} onClick={() => setCurrent(path)}>
              <Folder size={16} />
              <strong>{leaf(path)}</strong>
              <small>
                <ChevronRight size={15} />
              </small>
            </button>
          </div>
        ))}
        {files.map(file => (
          <FileRow
            key={file.id}
            file={file}
            openFile={openFile}
            move={editable && project ? move : undefined}
          />
        ))}
        {empty && (
          <div className={s.row}>
            <p className={s.hint}>此处暂无文件。</p>
            {folder && editable && (
              <button disabled={busy} onClick={() => removeFolder(folder)} className={s.danger}>
                <Trash2 size={14} />
                删除空文件夹
              </button>
            )}
          </div>
        )}
      </div>
      {editable && (
        <p className={s.hint}>导入文件时会保留原件，每份上限 32 MB。打开文件可查看历史版本。</p>
      )}
    </section>
  )
}

export function RecycleBin({ data, openFile }: { data: Overview; openFile: Open }) {
  const [selected, setSelected] = useState('')
  const discarded = data.files.filter(f => !!f.archived)
  const files = discarded.filter(f => !selected || (f.project ?? 'shared') === selected)
  return (
    <section className={s.card}>
      <div className={s.row}>
        <h2>回收站 · {files.length}</h2>
        <select
          aria-label="回收站范围"
          value={selected}
          onChange={e => setSelected(e.target.value)}
        >
          <option value="">全部文件</option>
          <option value="shared">共享文件</option>
          {data.projects.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <p className={s.hint}>
        {discarded.length
          ? '打开文件后可查看历史版本或恢复到原位置。已归档项目中的文件需先恢复项目。'
          : '回收站为空。'}
      </p>
      {files.map(file => (
        <FileRow
          key={file.id}
          file={file}
          openFile={openFile}
          showPath
          subtitle={data.projects.find(p => p.id === file.project)?.name || '共享文件'}
        />
      ))}
    </section>
  )
}

export function PathEditor({
  project,
  folder,
  file,
  busy,
  save,
}: {
  project: string
  folder: string
  file?: ProjectFile
  busy: boolean
  save: Save
}) {
  const [path, setPath] = useState(file?.name || (folder ? folder + '/' : ''))
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void save(async () => {
          if (file)
            await api('/files/' + file.id + '/move', 'POST', { version: file.version, name: path })
          else await api('/folders', 'POST', { project, name: path })
        })
      }}
    >
      <label>
        {file ? '新路径（含文件名）' : '文件夹路径'}
        <input
          value={path}
          required
          maxLength={500}
          onChange={e => setPath(e.target.value)}
          placeholder={file ? '复习资料/错题.md' : '复习资料/错题'}
        />
      </label>
      <p className={s.hint}>从项目根目录开始，用 / 分隔各层文件夹。缺少的文件夹会自动创建。</p>
      <button
        className={s.primary}
        disabled={busy || !path.trim() || path.endsWith('/') || file?.name === path}
      >
        {file ? '保存新路径' : '创建文件夹'}
      </button>
    </form>
  )
}
