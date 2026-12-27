import { useState } from 'react'
import type { ForestNode, Submit, TreeIndex } from './forest'
import { useForestText } from './useForest'
import s from './forest.module.css'

export type Edit =
  | { mode: 'new'; parent?: ForestNode; region?: string }
  | { mode: 'edit' | 'link' | 'merge'; node: ForestNode }

interface EditorProps {
  edit: Edit
  index: TreeIndex
  submit: Submit
  close: () => void
  saved: (node: ForestNode) => void
}

export function ForestEditor({ edit, index, submit, close, saved }: EditorProps) {
  const l = useForestText()
  const node = edit.mode === 'new' ? undefined : edit.node
  const previous = edit.mode === 'new' ? edit.parent?.id : node?.parent_id
  const [parentId, setParentId] = useState(previous || '')
  const [region, setRegion] = useState(
    edit.mode === 'new' ? edit.region || '' : index.ancestors(edit.node)[0].region
  )
  const [name, setName] = useState(node?.name || '')
  const [report, setReport] = useState(node?.self_report || '')
  const [otherId, setOther] = useState('')
  const [label, setLabel] = useState('')
  const [detail, setDetail] = useState('')
  const [reverse, setReverse] = useState(false)
  const parent = index.byId.get(parentId)
  const other = index.byId.get(otherId)
  const connect = edit.mode === 'link' || edit.mode === 'merge'
  const choices = [...index.byId.values()]
  const title = {
    new: parent ? l('新增分支', 'Add branch') : l('新建知识树', 'New tree'),
    edit: l('编辑或移动', 'Edit or move'),
    link: l('添加联系', 'Add connection'),
    merge: l('合并为同一主题', 'Merge as one topic'),
  }
  async function save() {
    if (edit.mode === 'link' || edit.mode === 'merge') {
      if (!other) return
      const result =
        edit.mode === 'merge'
          ? await submit({ action: 'merge', id: edit.node.id, target_id: other.id })
          : await submit({
              action: 'link',
              from_id: reverse ? other.id : edit.node.id,
              to_id: reverse ? edit.node.id : other.id,
              label: label.trim(),
              detail: detail.trim(),
            })
      if (result) close()
      return
    }
    const result = await submit({
      action: node ? 'update_node' : 'create_node',
      id: node?.id,
      name: name.trim(),
      parent_id: parentId || null,
      region: parent ? index.ancestors(parent)[0].region : region.trim(),
      self_report: other ? undefined : report.trim(),
      topic_id: other?.topic_id,
    })
    if (result) {
      const current = result.nodes.find(n => (node ? n.id === node.id : !index.byId.has(n.id)))
      if (current) saved(current)
      else close()
    }
  }
  return (
    <form
      className={s.stack}
      onSubmit={event => {
        event.preventDefault()
        void save()
      }}
    >
      <h2>{title[edit.mode]}</h2>
      {node && <p className={s.hint}>{index.breadcrumb(node)}</p>}
      {edit.mode !== 'edit' && (
        <label>
          {connect
            ? l('另一个主题', 'Other topic')
            : l('引用已有主题（可选）', 'Reuse an existing topic (optional)')}
          <select
            value={otherId}
            required={connect}
            onChange={event => {
              const choice = index.byId.get(event.target.value)
              setOther(event.target.value)
              if (!connect && choice) setName(choice.name)
            }}
          >
            <option value="">
              {connect ? l('选择主题', 'Choose topic') : l('独立主题', 'Separate topic')}
            </option>
            {choices
              .filter(n => !node || n.topic_id !== node.topic_id)
              .map(n => (
                <option value={n.id} key={n.id}>
                  {index.breadcrumb(n)}
                </option>
              ))}
          </select>
        </label>
      )}
      {edit.mode === 'merge' && (
        <p className={s.hint}>
          {l(
            '保留两个树中的位置，共用自述和学习足迹。只在含义相同时合并。',
            'Keep both positions and share their background and activities. Merge only if the topics mean the same thing.'
          )}
        </p>
      )}
      {edit.mode === 'link' && (
        <>
          <label>
            {l('方向', 'Direction')}
            <select
              value={reverse ? 'reverse' : 'forward'}
              onChange={event => setReverse(event.target.value === 'reverse')}
            >
              <option value="forward">
                {edit.node.name} → {other?.name || '…'}
              </option>
              <option value="reverse">
                {other?.name || '…'} → {edit.node.name}
              </option>
            </select>
          </label>
          <label>
            {l('联系', 'Connection')}
            <input
              required
              value={label}
              onChange={event => setLabel(event.target.value)}
              placeholder={l('例如，用于求解', 'For example, used to solve')}
            />
          </label>
          <label>
            {l('说明与依据', 'Explanation and evidence')}
            <textarea rows={4} value={detail} onChange={event => setDetail(event.target.value)} />
          </label>
        </>
      )}
      {!connect && (
        <>
          <label>
            {l('名称', 'Name')}
            <input required value={name} onChange={event => setName(event.target.value)} />
          </label>
          <label>
            {l('上一级', 'Parent')}
            <select value={parentId} onChange={event => setParentId(event.target.value)}>
              <option value="">{l('作为一棵独立的树', 'Make a separate tree')}</option>
              {choices
                .filter(n => !node || !index.ancestors(n).some(a => a.id === node.id))
                .map(n => (
                  <option key={n.id} value={n.id}>
                    {index.breadcrumb(n)}
                  </option>
                ))}
            </select>
          </label>
          {!parent && (
            <label>
              {l('区域', 'Region')}
              <input
                required
                value={region}
                list="forest-regions"
                onChange={event => setRegion(event.target.value)}
                placeholder={l('输入新区域，或选择已有区域', 'Enter a new or existing region')}
              />
              <datalist id="forest-regions">
                {[...index.roots.keys()].map(region => (
                  <option key={region} value={region} />
                ))}
              </datalist>
            </label>
          )}
          {other ? (
            <p className={s.hint}>
              {l(
                '这两个位置将共用同一份自述和学习足迹。',
                'Both positions will share the same background and activities.'
              )}
            </p>
          ) : (
            <label>
              {l('本人自述', 'Self-reported background')}
              <textarea rows={5} value={report} onChange={event => setReport(event.target.value)} />
              <span className={s.hint}>
                {l(
                  '自述不记录学习时间。共享主题的修改会在所有位置生效。',
                  'No study date is assigned. Edits to shared topics apply to all positions.'
                )}
              </span>
            </label>
          )}
        </>
      )}
      <div className={s.row}>
        <button
          className={s.primary}
          disabled={
            connect
              ? !other || (edit.mode === 'link' && !label.trim())
              : !name.trim() || (!parent && !region.trim())
          }
        >
          {edit.mode === 'merge' ? l('确认合并', 'Merge') : l('保存', 'Save')}
        </button>
        <button className={s.quiet} type="button" onClick={close}>
          {l('取消', 'Cancel')}
        </button>
      </div>
    </form>
  )
}
