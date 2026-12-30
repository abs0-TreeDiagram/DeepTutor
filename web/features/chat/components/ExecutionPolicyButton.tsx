'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Shield, ShieldAlert, ShieldOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  executionPolicies,
  isExecutionPolicy,
  policyDetails,
  policyLabels,
  type ExecutionPolicy,
} from '@/lib/execution-policy'
import { scopedUrl } from '@/lib/workspace-scope'
import { apiFetch } from '@/shared/api/client'
import { Dialog } from '@/shared/ui/Dialog'
import { Button } from '@/shared/ui/Button'
import Tooltip from '@/shared/ui/Tooltip'

type Policy = ExecutionPolicy | 'inherit'
type SessionPolicy = { policy: Policy; default_policy: ExecutionPolicy }

async function request(url: string, policy?: Policy): Promise<SessionPolicy> {
  const response = await apiFetch(url, {
    cache: 'no-store',
    ...(policy && {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy }),
    }),
  })
  const data = await response.json()
  if (
    !response.ok ||
    !isExecutionPolicy(data?.default_policy) ||
    (data.policy !== 'inherit' && !isExecutionPolicy(data.policy))
  ) {
    throw new Error(typeof data?.detail === 'string' ? data.detail : '')
  }
  return data
}

export function ExecutionPolicyButton({
  sessionId,
  workspaceId,
}: {
  sessionId: string
  workspaceId?: string
}) {
  const url = scopedUrl(
    '/api/execution-policy/session/' + encodeURIComponent(sessionId),
    workspaceId
  )
  // Never retain the selected policy or a pending edit when moving between branches.
  return <SessionPolicyControl key={url} url={url} />
}

function SessionPolicyControl({ url }: { url: string }) {
  const { t } = useTranslation()
  const [current, setCurrent] = useState<SessionPolicy>()
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<Policy>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const active = current?.policy === 'inherit' ? current.default_policy : current?.policy
  const effective = selection === 'inherit' ? current?.default_policy : selection

  useEffect(() => {
    let live = true
    setFailed(false)
    void request(url)
      .then(result => {
        if (!live) return
        setCurrent(result)
        setSelection(result.policy)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [url, attempt])

  async function save() {
    if (!selection || saving) return
    setSaving(true)
    setError('')
    try {
      setCurrent(await request(url, selection))
      setOpen(false)
    } catch (err) {
      setError((err instanceof Error && err.message) || t('Could not save the execution policy.'))
    } finally {
      setSaving(false)
    }
  }

  const title = t('Code execution policy')
  const Icon = active === 'full' ? ShieldAlert : active === 'deny' ? ShieldOff : Shield
  return (
    <>
      <Tooltip
        label={active ? title + ' · ' + t(policyLabels[active]) : title}
        side="bottom"
        suppressed={open}
      >
        <button
          type="button"
          aria-label={title}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition hover:bg-[var(--muted)] ${active === 'full' ? 'text-[var(--destructive)]' : 'text-[var(--muted-foreground)]'}`}
          onClick={() => {
            setError('')
            setSelection(undefined)
            retry(i => i + 1)
            setOpen(true)
          }}
        >
          <Icon aria-hidden size={16} strokeWidth={1.7} />
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <Dialog
            open
            title={title}
            description={t(
              'Applies to this conversation only. Scheduled tasks keep their own policy.'
            )}
            onClose={() => setOpen(false)}
            busy={saving}
            closeLabel={t('Close')}
            footer={
              <>
                <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
                  {t('Cancel')}
                </Button>
                <Button
                  variant={effective === 'full' ? 'danger' : 'primary'}
                  disabled={!selection || selection === current?.policy}
                  loading={saving}
                  onClick={() => void save()}
                >
                  {effective === 'full' ? t('Allow unreviewed execution') : t('Save')}
                </Button>
              </>
            }
          >
            {failed ? (
              <Button variant="secondary" onClick={() => retry(i => i + 1)}>
                {t('Could not load the execution policy. Retry')}
              </Button>
            ) : current && selection ? (
              <div className="grid gap-2">
                {(['inherit', ...executionPolicies] as const).map(value => (
                  <label
                    key={value}
                    className="flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3 py-2.5 text-sm has-[:checked]:border-primary"
                  >
                    <input
                      type="radio"
                      name="execution-policy"
                      value={value}
                      checked={selection === value}
                      className="mt-1 accent-[var(--primary)]"
                      disabled={saving}
                      onChange={() => setSelection(value)}
                    />
                    <span>
                      <span className="font-medium">
                        {value === 'inherit'
                          ? t('Follow the global policy') +
                            ' · ' +
                            t(policyLabels[current.default_policy])
                          : t(policyLabels[value])}
                      </span>
                      {value !== 'inherit' && (
                        <span
                          className={`mt-1 block text-xs leading-relaxed ${value === 'full' ? 'text-[var(--destructive)]' : 'text-muted-foreground'}`}
                        >
                          {t(policyDetails[value])}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p role="status">{t('Loading...')}</p>
            )}
            {error && (
              <p className="mt-3 text-sm text-[var(--destructive)]" role="alert">
                {error}
              </p>
            )}
          </Dialog>,
          document.body
        )}
    </>
  )
}
