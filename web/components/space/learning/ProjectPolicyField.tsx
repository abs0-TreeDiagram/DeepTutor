import type { ProjectPolicy } from '@/lib/learning-api'

type Translate = (cn: string, en: string) => string

export function validPolicy(policy: ProjectPolicy) {
  return policy.mode !== 'custom' || !!policy.instructions.trim()
}

export function projectPayload(policy: ProjectPolicy) {
  return policy.mode === 'custom' ? policy : { ...policy, instructions: '' }
}

export function policyLabel(mode: ProjectPolicy['mode'], tr: Translate) {
  if (mode === 'none') return tr('不安排项目', 'No projects')
  if (mode === 'custom') return tr('自定义项目安排', 'Custom projects')
  return tr('按研究价值自主安排', 'Let the tutor choose')
}

export function ProjectPolicyField({
  policy,
  onChange,
  tr,
  disabled,
}: {
  policy: ProjectPolicy
  onChange: (policy: ProjectPolicy) => void
  tr: Translate
  disabled?: boolean
}) {
  return (
    <fieldset disabled={disabled} className="mt-4 space-y-2 text-sm">
      <legend className="mb-1 font-medium">{tr('项目式知识点', 'Optional projects')}</legend>
      <div className="flex flex-wrap gap-2">
        {(['auto', 'none', 'custom'] as const).map(mode => (
          <label
            key={mode}
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs has-[:checked]:border-[var(--primary)] has-[:checked]:bg-[var(--primary)]/5"
          >
            <input
              className="accent-[var(--primary)]"
              type="radio"
              name="project-policy"
              value={mode}
              checked={policy.mode === mode}
              onChange={() => onChange({ ...policy, mode })}
            />
            {policyLabel(mode, tr)}
          </label>
        ))}
      </div>
      {policy.mode === 'custom' && (
        <textarea
          aria-label={tr('项目安排要求', 'Project instructions')}
          className="block w-full rounded-xl border border-[var(--border)] bg-[var(--background)] p-3"
          value={policy.instructions}
          rows={3}
          required
          maxLength={4000}
          placeholder={tr(
            '可指定题目、范围和复习意愿。例如，安排投影定理的证明和算法实现，可酌情补充其他项目，只复习证明。',
            'List projects or set a scope. For example, prove the projection theorem and implement it. Add other projects if useful. Review only the proof.'
          )}
          onChange={event => onChange({ ...policy, instructions: event.target.value })}
        />
      )}
      <p className="text-xs leading-5 text-[var(--muted-foreground)]">
        {tr(
          '项目可随时进入或跳过，不影响主线进度。商议大纲时仍可调整。',
          'Projects are optional and do not affect course progress. You can revise them with the tutor.'
        )}
      </p>
    </fieldset>
  )
}
