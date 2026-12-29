import { Suspense } from 'react'
import ProjectsPage from '@/features/projects/ProjectsPage'

export default function Projects() {
  return (
    <Suspense fallback={null}>
      <ProjectsPage />
    </Suspense>
  )
}
