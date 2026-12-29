'use client'

import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import KnowledgeForest from '@/features/forest/KnowledgeForest'

function ForestSelection() {
  const query = useSearchParams()
  return <KnowledgeForest initialNodeId={query.get('node') ?? undefined} />
}

export default function KnowledgeForestPage() {
  return (
    <Suspense fallback={null}>
      <ForestSelection />
    </Suspense>
  )
}
