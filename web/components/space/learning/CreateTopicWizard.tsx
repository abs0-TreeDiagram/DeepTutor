'use client'

import { useMemo, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Languages,
  Presentation,
  Route,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react'

import ModelSelector from '@/components/chat/home/ModelSelector'
import { createEnglish, type Course } from '@/lib/english'
import type { LLMSelection } from '@/features/chat/model/protocol'
import { useLLMOptions } from '@/hooks/useLLMOptions'
import { useModalDialog } from '@/hooks/useModalDialog'
import {
  catalogTranslate,
  hydrateTopicSource,
  toggleSourceSelection,
  useTopicSourceLibrary,
} from '@/hooks/useTopicSourceLibrary'
import {
  createMasteryTopic,
  type CreateTopicInput,
  type MasteryTopic,
  type ProjectPolicy,
  type TopicSourceInput,
} from '@/lib/learning-api'

import { GoalStep, SourcesStep } from './TopicWizardSteps'
import { ClassroomPicker } from './Classroom'
import { api as yanhe } from '@/components/yanhe/library'
import { ProjectPolicyField, projectPayload, validPolicy } from './ProjectPolicyField'
import { TutorialWorkshop } from './TutorialWorkshop'
import type { TutorialProject } from '@/lib/mastery-tutorials'

/**
 * Creating a mastery goal: state the goal, choose the materials, done.
 *
 * The outline used to be the third step here — generated up front and edited
 * in a form before the learner had said a word to the tutor. That put the most
 * consequential decision of the whole course behind a static editor, at the
 * one moment the learner knows least about what the material actually holds.
 * Now creation stops at the materials, and the goal's first session designs
 * the outline in conversation, where "make this one harder" and "I already
 * know that chapter" are things you can simply say.
 *
 * So this dialog no longer names the goal either: a name is derived from the
 * goal server-side and stays renameable. Two boxes, not four.
 */
export function CreateTopicWizard({
  onClose,
  onCreated,
  onEnglishCreated,
  returnFocusRef,
}: {
  onClose: () => void
  onCreated: (topic: MasteryTopic, selection: LLMSelection | null) => void
  onEnglishCreated: (course: Course) => void
  returnFocusRef: RefObject<HTMLElement | null>
}) {
  const { t, i18n } = useTranslation()
  const tr = catalogTranslate(t, !!i18n?.language?.startsWith('zh'))
  const [workshop, setWorkshop] = useState<'new' | 'history' | null>(null)
  const sourceTr = useMemo(() => catalogTranslate(t, false), [t])
  const [step, setStep] = useState(1)
  const [mode, setMode] = useState<'regular' | 'classroom' | 'english'>('regular')
  const [courseId, setCourseId] = useState('')
  const english = mode === 'english'
  const classroom = mode === 'classroom'
  const [name, setName] = useState(tr('六级与大英赛', 'CET-6 and NECCS'))
  const [interests, setInterests] = useState(
    tr(
      '侧重写作与翻译。喜欢数学、科学与中国文化，想积累适合向海外读者介绍中国的英语表达。',
      'Writing and translation, especially about mathematics, science and Chinese culture.'
    )
  )
  const [goal, setGoal] = useState('')
  const [policy, setPolicy] = useState<ProjectPolicy>({ mode: 'auto', instructions: '' })
  const [emoji, setEmoji] = useState('🧭')
  const {
    library,
    loading: libraryLoading,
    candidates,
    childLists,
    loadChildren,
  } = useTopicSourceLibrary(sourceTr)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [llm, setLlm] = useState<LLMSelection | null>(null)
  const { options, activeDefault, loading: llmLoading, error: llmError, refresh } = useLLMOptions()
  const dialogRef = useModalDialog(onClose, busy, returnFocusRef)

  const toggleSource = (key: string) => {
    setSelected(previous => toggleSourceSelection(previous, key, candidates))
  }

  const create = async (tutorial?: TutorialProject) => {
    setBusy(true)
    setError(null)
    try {
      if (english) {
        onEnglishCreated(
          await createEnglish({
            title: name.trim(),
            interests: interests.trim(),
            llm_selection: llm,
          })
        )
        return
      }
      const chosen = candidates.filter(candidate => selected.has(candidate.key))
      if (tutorial && (!tutorial.source || tutorial.status !== 'ready')) return
      const hydrated = tutorial?.source
        ? [tutorial.source]
        : await Promise.all(chosen.map(hydrateTopicSource))
      if (classroom) {
        const topic = await yanhe<MasteryTopic>('/classroom', {
          course_id: courseId,
          llm_selection: llm,
          sources: hydrated,
        })
        onCreated(topic, llm)
        return
      }
      const learningGoal = tutorial?.goal ?? goal.trim()
      const sources: TopicSourceInput[] = [
        {
          kind: 'goal',
          label: t('Learning goal'),
          excerpt: learningGoal,
        },
        ...hydrated,
      ]
      const payload: CreateTopicInput = {
        goal: learningGoal,
        emoji: tutorial?.emoji ?? emoji,
        sources,
        project_policy: tutorial?.project_policy ?? projectPayload(policy),
        tutorial_projects: tutorial?.proposal?.projects ?? [],
        // No outline yet: the first session designs it with the tutor.
        modules: [],
      }
      onCreated(await createMasteryTopic(payload), llm)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Creation failed. Please retry.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--overlay)] p-0 backdrop-blur-[2px] sm:items-center sm:p-6"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-topic-title"
        tabIndex={-1}
        className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-[26px] border border-[var(--border)] bg-[var(--card)] shadow-2xl outline-none sm:max-h-[88dvh] sm:rounded-xl"
      >
        <header className="flex items-start justify-between border-b border-[var(--border)] px-5 py-4 sm:px-7 sm:py-5">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--primary)]">
              <Sparkles className="h-3.5 w-3.5" />
              {t('New mastery goal')}
            </div>
            <h2
              id="create-topic-title"
              className="mt-1 text-xl font-semibold tracking-tight text-[var(--foreground)]"
            >
              {workshop
                ? tr('Codex 完全教程', 'Codex tutorials')
                : english
                  ? tr('在阅读与写作中积累英语', 'Learn English through reading and writing')
                  : step === 1
                    ? classroom
                      ? tr('选择延河之舟课程', 'Choose a Yanhe course')
                      : t('What do you want to master?')
                    : t('Choose materials')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t('Close')}
            className="rounded-lg p-2 text-[var(--muted-foreground)] hover:bg-[var(--accent)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {!workshop && step === 1 && (
          <div
            className="mx-5 mt-4 flex gap-1 rounded-xl bg-[var(--muted)] p-1 sm:mx-7"
            role="group"
            aria-label={tr('学习方式', 'Learning mode')}
          >
            {(
              [
                ['regular', Route, tr('知识学习', 'Knowledge path')],
                ['classroom', Presentation, tr('课堂精通之路', 'Classroom path')],
                ['english', Languages, tr('英语学习', 'English learning')],
              ] as const
            ).map(([value, Icon, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={mode === value}
                disabled={busy}
                onClick={() => {
                  if (mode !== value) setSelected(new Set())
                  setMode(value)
                  setError(null)
                }}
                className={
                  'flex flex-1 items-center justify-center gap-2 rounded-lg px-2 py-2 text-sm transition ' +
                  (mode === value
                    ? 'bg-[var(--card)] font-semibold text-[var(--foreground)] shadow-sm'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]')
                }
              >
                <Icon size={16} />
                {label}
              </button>
            ))}
          </div>
        )}
        {!workshop && step === 2 && (
          <div className="border-b border-[var(--border)] px-5 py-3 sm:px-7">
            <ol className="grid grid-cols-2 gap-2" aria-label={t('Creation steps')}>
              {[classroom ? tr('课程', 'Course') : t('Goal'), t('Materials')].map(
                (label, index) => {
                  const number = index + 1
                  const active = number === step
                  const done = number < step
                  return (
                    <li key={label} className="flex items-center gap-2">
                      <span
                        className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold ${
                          active || done
                            ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                            : 'bg-[var(--muted)] text-[var(--muted-foreground)]'
                        }`}
                      >
                        {done ? <Check className="h-3 w-3" /> : number}
                      </span>
                      <span
                        className={`hidden text-xs sm:inline ${
                          active
                            ? 'font-medium text-[var(--foreground)]'
                            : 'text-[var(--muted-foreground)]'
                        }`}
                      >
                        {label}
                      </span>
                    </li>
                  )
                }
              )}
            </ol>
          </div>
        )}

        <div key={workshop || step} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
          {workshop && (
            <TutorialWorkshop
              fresh={workshop === 'new'}
              policy={policy}
              onPolicy={setPolicy}
              tr={tr}
              goal={goal}
              emoji={emoji}
              busy={busy}
              chosen={candidates.filter(candidate => selected.has(candidate.key))}
              onUse={project => void create(project)}
            />
          )}
          {english && (
            <fieldset className="grid gap-4 text-sm" disabled={busy}>
              <p className="leading-6 text-[var(--muted-foreground)]">
                {tr(
                  '从感兴趣的文章开始，随读随问。几天后，查过的表达会有机会在新语境中再出现。写作和翻译随时可以开始。',
                  'Read about your interests and ask about expressions as you go. Encounter them in new contexts a few days later, and write or translate whenever you like.'
                )}
              </p>
              <label className="font-medium">
                {tr('课程名称', 'Course name')}
                <input
                  value={name}
                  maxLength={100}
                  onChange={e => setName(e.target.value)}
                  className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-4 py-3 font-normal"
                />
              </label>
              <label className="font-medium">
                {tr('感兴趣的话题和备考方向', 'Interests and exam goals')}
                <textarea
                  value={interests}
                  maxLength={1200}
                  rows={3}
                  onChange={e => setInterests(e.target.value)}
                  className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-4 py-3 font-normal leading-6"
                />
              </label>
            </fieldset>
          )}
          {classroom && step === 1 && <ClassroomPicker value={courseId} onChange={setCourseId} />}
          {mode === 'regular' && !workshop && step === 1 && (
            <>
              <GoalStep goal={goal} emoji={emoji} onGoal={setGoal} onEmoji={setEmoji} />
              <ProjectPolicyField policy={policy} onChange={setPolicy} tr={tr} />
            </>
          )}
          {!workshop && step === 2 && (
            <SourcesStep
              knowledgeOnly={classroom}
              library={library}
              loading={libraryLoading}
              selected={selected}
              onToggle={toggleSource}
              childLists={childLists}
              onExpand={loadChildren}
            />
          )}
          <fieldset disabled={busy} className="mt-5 border-0 p-0">
            {workshop && (
              <legend className="mb-1 text-xs text-[var(--muted-foreground)]">
                {tr('建课后使用的导师模型', 'Tutor model after course creation')}
              </legend>
            )}
            <ModelSelector
              options={options}
              activeDefault={activeDefault}
              value={llm}
              loading={llmLoading}
              error={llmError}
              onChange={setLlm}
              onRefresh={() => void refresh({ force: true })}
              allowSystemDefault
              pinned
              placement="dialog"
            />
          </fieldset>
          {error && (
            <div className="mt-5 flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/[0.06] p-3 text-xs leading-5 text-red-700 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {error}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between border-t border-[var(--border)] px-5 py-4 sm:px-7">
          <button
            type="button"
            onClick={() => {
              setWorkshop(null)
              setError(null)
              if (!workshop) setStep(1)
            }}
            disabled={(!workshop && step === 1) || busy}
            className="inline-flex h-10 items-center gap-2 rounded-xl px-3 text-sm text-[var(--muted-foreground)] hover:bg-[var(--accent)] disabled:invisible"
          >
            <ArrowLeft className="h-4 w-4" />
            {t('Back')}
          </button>
          {mode === 'regular' && !workshop && (
            <button
              type="button"
              disabled={busy || (step === 2 && selected.size === 0)}
              onClick={() => {
                setError(null)
                setWorkshop(step === 1 ? 'history' : 'new')
              }}
              className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-[var(--primary)] hover:bg-[var(--accent)] disabled:opacity-45"
            >
              <BookOpen className="size-4 shrink-0" />
              {step === 1
                ? tr('教程任务', 'Tutorial projects')
                : tr('由 Codex 编写完全教程', 'Write a tutorial with Codex')}
            </button>
          )}
          {workshop ? null : english ? (
            <button
              type="button"
              onClick={() => void create()}
              disabled={busy || !name.trim()}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-50"
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : <BookOpen size={16} />}
              {busy ? t('Creating…') : tr('开始英语学习', 'Start learning English')}
            </button>
          ) : step === 1 ? (
            <button
              type="button"
              onClick={() => setStep(2)}
              disabled={classroom ? !courseId : !goal.trim() || !validPolicy(policy)}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-sm font-medium text-[var(--primary-foreground)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t('Choose sources')}
              <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void create()}
              disabled={busy || (classroom ? !courseId : !validPolicy(policy))}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {busy
                ? t('Creating…')
                : classroom
                  ? tr('创建课堂精通之路', 'Create classroom path')
                  : t('Design the outline with the tutor')}
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}
