'use client'

import { useParams, useSearchParams } from 'next/navigation'
import { ProjectWorkspace } from '@/components/space/learning/ProjectWorkspace'

export default function MasteryProjectPage() {
  const { pathId, kpId } = useParams<{ pathId: string; kpId: string }>()
  const search = useSearchParams()
  const profile = search.get('profile')
  const model = search.get('model')
  return (
    <ProjectWorkspace
      key={JSON.stringify([pathId, kpId])}
      pathId={pathId}
      kpId={kpId}
      selection={
        profile && model
          ? { profile_id: profile, model_id: model, reasoning_effort: search.get('effort') }
          : null
      }
    />
  )
}
