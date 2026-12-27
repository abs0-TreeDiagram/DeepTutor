import { notFound } from 'next/navigation'
import { EnglishWorkspace } from '@/components/space/learning/english/Workspace'

export default async function EnglishPage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params
  if (!/^[a-f0-9]{32}$/.test(courseId)) notFound()
  return <EnglishWorkspace courseId={courseId} />
}
