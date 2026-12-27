import { expect, test, type Page } from '@playwright/test'
import type { Forest, ForestNode } from '@/features/forest/forest'
import { sourceModuleInventory } from './fixtures/modules'
import { emptyLearningIndex } from './fixtures/learning-index'
import { emptyTaskBoard } from './fixtures/task-board'

test.use({ channel: process.env.PLAYWRIGHT_CHANNEL, serviceWorkers: 'block' })

function example(): Forest {
  const node = (
    id: string,
    name: string,
    region: string,
    parent_id: string | null = null,
    topic_id = id
  ): ForestNode => ({ id, name, region, parent_id, topic_id, self_report: '', summary: '' })
  return {
    revision: 1,
    conversation: [],
    draft: null,
    profile: [],
    can_undo: false,
    settings: { personal: false, preferences: true, background: true, auto: false },
    nodes: [
      node('analysis', '分析', '基础数学'),
      node('series', '傅里叶级数', '基础数学', 'analysis'),
      node('compact', '紧致性', '基础数学', 'analysis'),
      node('topology', '拓扑学', '基础数学'),
      node('compact2', '紧致性', '基础数学', 'topology', 'compact'),
      node('eq', '偏微分方程', '应用数学'),
      { ...node('heat', '热方程', '应用数学', 'eq'), self_report: '熟悉分离变量法' },
      node('image', '图像处理', '计算机科学'),
      node('blur', '高斯平滑', '计算机科学', 'image'),
    ],
    relations: [
      { id: '1', from_id: 'series', to_id: 'heat', label: '求解', detail: '按正弦级数展开初值' },
      { id: '2', from_id: 'heat', to_id: 'blur', label: '应用', detail: '卷积形式' },
    ],
    activities: [
      {
        id: 'a',
        topic_id: 'heat',
        source: '精通之路',
        message_id: 'm',
        note: '讨论热核',
        at: 1797625700,
      },
      { id: 'b', topic_id: 'compact', source: '对话', note: '讨论开覆盖', at: 1792109300 },
    ],
  }
}

async function fixtures(page: Page) {
  // Never let a mutation escape the disposable browser fixture.
  const forest = example()
  const writes: string[] = []
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const json = (value: unknown) => route.fulfill({ json: value })
    if (path === '/api/memory/forest/source/a')
      return json({ messages: [{ role: 'user', content: '热核是什么？' }] })
    if (path === '/api/memory/forest') {
      if (request.method() === 'POST') {
        const cmd = request.postDataJSON()
        writes.push(cmd.action)
        if (cmd.revision !== forest.revision) return route.fulfill({ status: 409 })
        forest.revision++
        if (cmd.action === 'chat') {
          forest.conversation.push(
            { role: 'user', content: cmd.message },
            { role: 'assistant', content: '请核对草案。' }
          )
          forest.draft = [
            { action: 'add', kind: 'profile', title: '讲解偏好', detail: '保留关键估计' },
          ]
        } else if (cmd.action === 'confirm') {
          forest.draft = null
          forest.can_undo = true
          forest.profile.push({ id: 'p', kind: 'preference', text: '保留关键估计' })
        } else return route.fulfill({ status: 400 })
      }
      return json(forest)
    }
    if (path === '/api/memory/settings')
      return json({
        update: { l2_budget: 1, l3_budget: 1 },
        audit: { l2_budget: 1, l3_budget: 1 },
        dedup: { iterations: 1, auto_after_update: false },
        merge: { auto_after_update: false, auto_after_audit: false, auto_after_dedup: false },
        chunking: {
          overlap_ratio: 0,
          boundary: 'sentence',
          min_chunk_chars: 200,
          max_chunk_chars: 1000,
        },
        reference: { enforce_required: true, drop_invalid_refs: false },
      })
    if (path === '/api/auth/status')
      return json({ enabled: false, authenticated: true, is_admin: true, role: 'admin' })
    if (path === '/api/modules') return json(sourceModuleInventory)
    if (path === '/api/settings' || path === '/api/settings/ui')
      return json({
        ui: { language: 'zh', response_language: 'zh', theme: 'light' },
        catalog: {
          version: 1,
          connections: [],
          services: Object.fromEntries(
            ['llm', 'task', 'embedding', 'search', 'tts', 'stt', 'imagegen', 'videogen'].map(
              key => [key, { active_profile_id: null, active_model_id: null, profiles: [] }]
            )
          ),
        },
        providers: {},
        connection_targets: [],
      })
    if (path === '/api/settings/draft') return json({ draft: null })
    if (path === '/api/settings/readiness') return json({ services: {}, rows: [], notices: [] })
    if (path === '/api/system/status') return json({ backend: { status: 'online' } })
    if (path === '/api/dashboard/learning-index') return json(emptyLearningIndex)
    if (path === '/api/task-board') return json(emptyTaskBoard)
    if (path === '/api/sessions') return json({ sessions: [] })
    if (['/api/workspaces', '/api/partners', '/api/partner-groups'].includes(path)) return json([])
    return json({})
  })
  return writes
}

test('forest navigation, evidence and settings-only interview', async ({ page }, info) => {
  test.setTimeout(75_000)
  await page.setViewportSize({ width: 1440, height: 920 })
  const writes = await fixtures(page)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/memory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('link', { name: /知识森林|Knowledge forest/ }).click()
  const button = (name: RegExp | string) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  await expect(button(/打开背景了解|Open interview/)).toHaveCount(0)
  await button('应用数学 / 偏微分方程 / 热方程').click()
  await expect(page.getByText('按正弦级数展开初值', { exact: true })).toBeVisible()
  await expect(page.getByText('卷积形式', { exact: true })).toBeVisible()
  await button(/查看原文|Show original/).click()
  await expect(page.getByText('热核是什么？')).toBeVisible()
  await button(/2026 (秋|Autumn)/).click()
  await expect(page.getByText('熟悉分离变量法')).toBeVisible()
  await expect(page.getByText('讨论热核')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('forest.png') })
  await button('基础数学 / 拓扑学 / 紧致性').click()
  await expect(page.getByText(/同一主题的其他位置|Also appears in/)).toBeVisible()
  await page.goto('/settings#memory', { waitUntil: 'domcontentloaded' })
  await button(/打开背景了解|Open interview/).click()
  const dialog = page.getByRole('dialog', { name: /背景了解|Background interview/ })
  await dialog
    .getByRole('textbox', { name: /补充背景|Add background/ })
    .fill('请在证明中保留关键估计。')
  await dialog.getByRole('button', { name: /发送|Send/ }).click()
  await expect(dialog.getByText('请核对草案。')).toBeVisible()
  await page.screenshot({ path: info.outputPath('background.png') })
  await dialog.getByRole('button', { name: /确认保存|Confirm changes/ }).click()
  await expect(dialog.getByRole('button', { name: /撤销上次修改|Undo last change/ })).toBeVisible()
  await dialog.getByRole('button', { name: /授权与维护|Access/ }).click()
  await expect(
    dialog.getByRole('checkbox', { name: /个人信息|Personal information/ })
  ).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual(['chat', 'confirm'])
  expect(errors).toEqual([])
})
