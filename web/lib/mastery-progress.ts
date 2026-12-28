import type { MasteryTopic } from './learning-api'
import { libraryItemKey } from './learning-library'

export type ProgressWindow = 7 | 14

interface Completion {
  courseKey: string
  module: string
  id: string
  name: string
  time: number
}

export interface ProgressDay {
  date: Date
  points: Completion[]
}

// Represent the browser's calendar date by an integer. Adjacent days are
// always one apart, including when the clock moves forward or back.
function localDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}

function offsetDate(today: Date, offset: number) {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset)
}

export function progressWindow(topics: MasteryTopic[], span: ProgressWindow, today: Date) {
  const last = localDay(today)
  const start = last - span + 1
  const days = Array.from({ length: span }, (_, i): ProgressDay => ({
    date: offsetDate(today, i - span + 1),
    points: [],
  }))

  const courses = topics.map(topic => {
    const key = libraryItemKey(topic, topic.path_id)
    const { total, mastered } = topic.map.counts
    const remaining = Math.max(0, total - mastered)
    let first = Infinity
    let dated = 0
    let gained = 0
    for (const chapter of topic.map.modules) {
      for (const point of chapter.knowledge_points) {
        if (point.project || point.status !== 'mastered') continue
        const time = topic.first_mastered_at?.[point.id]
        if (!time || time <= 0) continue
        const day = localDay(new Date(time * 1000))
        if (!Number.isFinite(day) || day > last) continue
        first = Math.min(first, day)
        dated++
        if (day < start) continue
        gained++
        days[day - start].points.push({
          courseKey: key,
          module: chapter.name,
          id: point.id,
          name: point.name,
          time,
        })
      }
    }

    // Days before the first pass don't penalize a new course. Once started,
    // idle days count too, so the estimate is in calendar days.
    const observed = gained ? last - Math.max(first, start) + 1 : 0
    const archived = topic.metadata.status === 'archived'
    const daysLeft =
      remaining === 0 && total > 0
        ? 0
        : archived || !gained
          ? null
          : Math.ceil((remaining * observed) / gained)
    return {
      key,
      topic,
      total,
      mastered,
      remaining,
      gained,
      observed,
      archived,
      undated: Math.max(0, mastered - dated),
      rate: observed ? gained / observed : null,
      daysLeft,
      finish: daysLeft ? offsetDate(today, daysLeft) : null,
    }
  })
  for (const day of days) day.points.sort((a, b) => a.time - b.time)
  return { days, courses }
}

export type CourseProgress = ReturnType<typeof progressWindow>['courses'][number]
