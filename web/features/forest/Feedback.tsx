import { Loader2, RefreshCw } from 'lucide-react'
import { useForestText, type ForestStore } from './useForest'
import s from './forest.module.css'

export function Feedback({ state }: { state: ForestStore }) {
  const l = useForestText()
  if (state.busy)
    return (
      <div role="status" className={s.row}>
        <Loader2 size={14} className="animate-spin" />
        {l('正在处理…', 'Working…')}
      </div>
    )
  if (!state.error) return null
  return (
    <div role="alert" className={s.warning}>
      {state.error}
      <button type="button" className={s.button} onClick={state.reload}>
        <RefreshCw size={13} />
        {l('重新载入', 'Reload')}
      </button>
    </div>
  )
}
