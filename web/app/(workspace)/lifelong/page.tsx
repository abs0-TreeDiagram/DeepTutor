'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { activeWorkspaceId, selectWorkspace } from '@/lib/workspace-scope'
import { timeline, type Topics } from '@/lib/lifelong'

export default function LearningTimeline() {
  const router = useRouter()
  const [error, setError] = useState('')
  useEffect(() => {
    if (activeWorkspaceId()) {
      const destination = new URL(location.href)
      destination.searchParams.delete('workspace')
      destination.searchParams.delete('dt_workspace')
      void selectWorkspace('', destination.pathname + destination.search)
      return
    }
    let live = true
    const query = new URLSearchParams(location.search)
    void timeline<Topics>('', {})
      .then(({ main, lines }) => {
        const id = lines.find(l => l.session_id === query.get('source'))?.session_id ?? main
        if (live)
          router.replace('/chat/' + id + (query.get('archive') === '1' ? '?timeline=archive' : ''))
      })
      .catch(err => {
        if (live) setError(err.message)
      })
    return () => {
      live = false
    }
  }, [router])
  return (
    <main className="m-auto p-8 text-sm text-[var(--muted-foreground)]">
      {error || '正在打开学习主线…'}
      {error && <Link className="ml-3 underline" href="/chat">打开新对话</Link>}
    </main>
  )
}
