'use client'

import { useState } from 'react'
import { AudioLines, RotateCcw, X } from 'lucide-react'
import { formatMediaTime as clock } from '@/lib/reading-media-time'
import { labels, type CaptionClock, type Detail, type Video } from './library'
import s from './Yanhe.module.css'
import a from './CaptionAlignment.module.css'

export type Preview = {
  id: string
  revision: number
  action: 'accept' | 'adjust' | 'restore'
  delta: number
}

function clockFor(row: Detail, action: Preview['action']) {
  if (action === 'restore') return null
  return action === 'accept' ? row.timing?.proposal : row.timing?.applied
}

// A preview only changes the player's text and outline. The stored timeline,
// playback position and audio source are untouched until explicitly saved.
export function previewLesson(row: Detail, draft: Preview): Detail {
  const base = clockFor(row, draft.action)
  const at = (t: number) =>
    Math.max(
      0,
      Math.round(1000 * (t * (base?.scale ?? 1) + (base?.offset ?? 0) + draft.delta)) / 1000
    )
  const start = (c: { start: number; sourceStart?: number }) => at(c.sourceStart ?? c.start)
  return {
    ...row,
    cues: row.cues.map(c => ({ ...c, start: start(c), end: at(c.sourceEnd ?? c.end) })),
    chapters: row.chapters.map(c => ({
      ...c,
      start: start(c),
      children: c.children?.map(item => ({ ...item, start: start(item) })),
    })),
  }
}

function movement(seconds: number) {
  if (Math.abs(seconds) < 0.005) return '无偏移'
  return (seconds > 0 ? '延后 ' : '提前 ') + Number(Math.abs(seconds).toFixed(2)) + ' 秒'
}

function describe(model: CaptionClock | null | undefined, last: number) {
  if (!model) return '使用原始时间'
  const drift = (model.scale - 1) * last
  return Math.abs(drift) < 0.1
    ? movement(model.offset)
    : '开头' + movement(model.offset) + '，末尾' + movement(model.offset + drift)
}

type Props = {
  lesson: Detail
  shown: Detail
  source?: Video
  preview?: Preview
  busy: boolean
  setPreview: (draft?: Preview) => void
  analyze: (source: Video, speech: boolean) => void
  save: (action: Preview['action'] | 'discard', delta: number) => void
  seek: (at: number) => void
  close: () => void
}

export default function CaptionAlignment({
  lesson,
  shown,
  source,
  preview,
  busy,
  setPreview,
  analyze,
  save,
  seek,
  close,
}: Props) {
  const [speech, setSpeech] = useState(false)
  const [typing, setTyping] = useState<string>()
  const applied = lesson.timing?.applied
  const proposed = lesson.timing?.proposal
  const last = lesson.cues.at(-1)
  const end = last?.sourceEnd ?? last?.end ?? 0
  const delta = preview?.delta ?? 0
  const selected = preview?.action === 'accept'
  const adjust = (action: Preview['action'], amount = 0) => {
    const value = Math.round(amount * 1000) / 1000
    if (Math.abs(value) <= 86400)
      setPreview(
        action === 'adjust' && !value
          ? undefined
          : {
              id: lesson.id,
              revision: lesson.revision,
              action,
              delta: value,
            }
      )
  }
  const move = (n: number) => adjust(selected ? 'accept' : 'adjust', n)
  const points = [...new Set([0, Math.floor(shown.cues.length / 2), shown.cues.length - 1])]
  return (
    <div className={a.panel}>
      <div className={s.line}>
        <strong>字幕对齐</strong>
        <button aria-label="关闭字幕对齐" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <p>已保存 · {describe(applied, end)}</p>
      <section>
        <strong>自动分析</strong>
        {source ? (
          <>
            <p>根据{labels[source]}的声音校准本节字幕。画面和音频保持原样。</p>
            <label>
              <input
                type="checkbox"
                checked={speech}
                disabled={busy}
                onChange={e => setSpeech(e.target.checked)}
              />
              允许语音模型复核
            </label>
            {speech ? (
              <small>
                最多向
                <a href="/settings/voice" target="_blank" rel="noreferrer">
                  语音识别服务
                </a>
                发送 3 段音频，每段 20 秒。在线服务可能收费。
              </small>
            ) : (
              <small>仅在本机分析声音和停顿，不上传录像或音频。</small>
            )}
            <div className={s.row}>
              <button
                className={s.primary}
                disabled={busy}
                onClick={() => {
                  analyze(source, speech)
                  setSpeech(false)
                }}
              >
                <AudioLines size={15} /> {proposed ? '重新分析' : '分析音频'}
              </button>
            </div>
          </>
        ) : (
          <p>下载录像后可以分析音频。</p>
        )}
      </section>
      {proposed && (
        <section className={a.result}>
          <strong>建议 · {describe(proposed, end)}</strong>
          <p>{proposed.summary}</p>
          {proposed.source && source && proposed.source !== source && (
            <small>建议依据{labels[proposed.source]}生成。可切回该画面试听。</small>
          )}
          <div className={s.row}>
            <button aria-pressed={selected} disabled={busy} onClick={() => adjust('accept')}>
              预览建议
            </button>
            <button disabled={busy} onClick={() => save('discard', 0)}>
              丢弃建议
            </button>
          </div>
        </section>
      )}
      <section>
        <strong>{selected ? '微调建议' : '手动微调'}</strong>
        <small>字幕先出现就延后，声音先出现就提前。</small>
        <div className={s.row}>
          <button disabled={busy} onClick={() => move(delta - 0.5)}>
            提前 0.5 秒
          </button>
          <button disabled={busy} onClick={() => move(delta + 0.5)}>
            延后 0.5 秒
          </button>
        </div>
        <label>
          <input
            type="number"
            aria-label="字幕偏移秒数"
            step="0.1"
            min="-86400"
            max="86400"
            value={typing ?? delta}
            disabled={busy}
            onChange={e => {
              setTyping(e.target.value)
              move(Number(e.target.value))
            }}
            onBlur={() => setTyping(undefined)}
          />
          秒，正数延后
        </label>
        {applied && (
          <div className={s.row}>
            <button disabled={busy} onClick={() => adjust('restore')}>
              <RotateCcw size={14} />
              预览原始时间
            </button>
          </div>
        )}
      </section>
      {preview && (
        <section className={a.result}>
          <strong>
            正在预览 ·{' '}
            {preview.action === 'restore'
              ? '原始时间'
              : (selected ? '建议时间' : '已保存时间') + (delta ? '再' + movement(delta) : '')}
          </strong>
          <p>点击时间试听。关闭面板会退出预览。</p>
          <div className={s.row}>
            {points.map(
              i =>
                shown.cues[i] && (
                  <button key={i} onClick={() => seek(Math.max(0, shown.cues[i].start - 1))}>
                    {clock(shown.cues[i].start)}
                  </button>
                )
            )}
          </div>
          <div className={s.row}>
            <button
              className={s.primary}
              disabled={busy}
              onClick={() => save(preview.action, delta)}
            >
              {preview.action === 'restore' ? '恢复原始时间' : '应用到本节'}
            </button>
            <button disabled={busy} onClick={() => setPreview()}>
              取消预览
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
