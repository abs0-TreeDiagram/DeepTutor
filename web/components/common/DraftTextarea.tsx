'use client'

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentPropsWithoutRef,
  type RefObject,
} from 'react'
import { useAutoSizedTextarea } from '@/lib/use-auto-sized-textarea'

type DraftProps = Omit<ComponentPropsWithoutRef<'textarea'>, 'value' | 'defaultValue'> & {
  value: string
  ref?: RefObject<HTMLTextAreaElement | null>
}

/**
 * Live previews and autosave need each edit, but the browser already has the
 * typed value. Passing it to a controlled textarea also replaces its default
 * text node, forcing Edge to revisit styles throughout a long transcript.
 * Only write to the field when loading, replacing or clearing a draft.
 */
export function DraftTextarea({ value, ref, ...props }: DraftProps) {
  const local = useRef<HTMLTextAreaElement>(null)
  const field = ref ?? local
  useLayoutEffect(() => {
    const node = field.current
    if (node && node.value !== value) node.value = value
  }, [field, value])
  return <textarea ref={field} {...props} />
}

export function AutoSizedDraftTextarea({
  minHeight,
  maxHeight,
  ref,
  ...props
}: DraftProps & { minHeight: number; maxHeight: number }) {
  const local = useRef<HTMLTextAreaElement>(null)
  const field = ref ?? local
  useAutoSizedTextarea(field, props.value, { min: minHeight, max: maxHeight, preferNative: true })
  return <DraftTextarea ref={field} {...props} />
}

/**
 * For answers and messages only needed at submit time. Keep the exact draft
 * through tab/option switches. Only an empty ↔ nonempty transition can change
 * button availability, so intermediate characters need no React updates.
 */
export function useSubmitDraft(initial = '') {
  const text = useRef(initial)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const [hasText, setHasText] = useState(() => !!initial.trim())
  const ref = useCallback((node: HTMLTextAreaElement | null) => {
    field.current = node
    if (node && node.value !== text.current) node.value = text.current
  }, [])
  const setValue = useCallback((value: string) => {
    const ready = !!value.trim()
    if (ready !== !!text.current.trim()) setHasText(ready)
    text.current = value
    if (field.current && field.current.value !== value) field.current.value = value
  }, [])
  const onChange = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => setValue(e.currentTarget.value),
    [setValue]
  )
  const getValue = useCallback(() => text.current, [])
  const focus = useCallback(() => field.current?.focus(), [])
  return { field: { ref, onChange }, hasText, getValue, setValue, focus }
}
