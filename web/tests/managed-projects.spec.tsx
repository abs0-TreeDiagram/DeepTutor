import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TaskEditor, FileEditor } from '@/features/projects/Editors'
import { ConversationSchedules } from '@/features/projects/ConversationSchedules'
import { api, type ProjectFile, type Overview } from '@/features/projects/api'
import type { Save } from '@/features/projects/Editors'
import ProjectsPage from '@/features/projects/ProjectsPage'
import { selectWorkspace } from '@/lib/workspace-scope'
import { saveWorkspace } from '@/lib/workspaces-api'
import { listAllSessions, updateSessionOrganization, type SessionSummary } from '@/lib/session-api'
import zh from '@/locales/zh/app.json'

const query = new URLSearchParams()
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => (zh as Record<string, string>)[key] ?? key }),
}))
vi.mock('next/navigation', () => ({ useSearchParams: () => query }))
vi.mock('@/hooks/useActiveWorkspaceId', () => ({ useActiveWorkspaceId: () => '' }))
vi.mock('@/lib/workspace-scope', () => ({
  selectWorkspace: vi.fn(),
  scopedUrl: (path: string) => path,
}))
vi.mock('@/lib/session-api', () => ({
  listAllSessions: vi.fn(),
  updateSessionOrganization: vi.fn(),
  sessionWorkspaceId: () => '',
}))
vi.mock('@/lib/workspaces-api', () => ({
  listWorkspaces: async () => [
    { workspace_id: 'general', kind: 'general', display_name: '通用' },
    { workspace_id: 'internal', kind: 'workspace', display_name: '课程', follows_root: true },
    { workspace_id: 'external', kind: 'workspace', display_name: '外部绑定', follows_root: false },
  ],
  saveWorkspace: vi.fn(async () => ({ workspace_id: 'created' })),
}))
vi.mock('@/lib/learning-api', () => ({ fetchMasteryTopicIndex: async () => [] }))
vi.mock('@/lib/english', () => ({ listEnglish: async () => [] }))

vi.mock('@/features/projects/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/projects/api')>()),
  api: vi.fn(),
}))

const save: Save = async work => {
  await work()
}
const shared: ProjectFile = {
  id: 'shared',
  name: '课堂讲义.md',
  project: null,
  kind: 'file',
  size: 10,
  editable: 1,
  readable: 1,
  archived: 0,
  version: 1,
  updated: 1,
}
const data: Overview = {
  projects: [
    { id: 'math', name: '数学', goal: '', revision: 1, source: '', archived: 0, updated: 1 },
  ],
  files: [
    shared,
    { ...shared, id: 'private', name: '笔记.md', project: 'math' },
    { ...shared, id: 'hidden', name: '已归档.md', archived: 1 },
  ],
  plans: [],
  archived: false,
}
beforeEach(() => {
  // jsdom has no native modal dialog implementation.
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  vi.mocked(api).mockResolvedValue({ id: 'new' })
})

it('shows a cron draft with the suggested wall time and consumes its token on confirmation', async () => {
  render(
    <TaskEditor
      data={data}
      busy={false}
      save={save}
      draft={{
        id: 'opaque',
        project: null,
        name: '检查',
        instruction: '核对资料',
        clock: '08:30',
        timezone: 'Asia/Shanghai',
        weekday: 1,
        source: 'chat:main',
      }}
    />
  )
  expect(screen.getByDisplayValue('08:30')).toBeTruthy()
  expect(screen.getByDisplayValue('每周一')).toBeTruthy()
  expect(api).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '创建项目并启用计划' }))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '',
      'POST',
      expect.objectContaining({
        source: 'chat:main',
        plan: expect.objectContaining({ draft: 'opaque', weekday: 1, clock: '08:30' }),
      })
    )
  )
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  Array.from(query.keys()).forEach(key => query.delete(key))
})

it('only switches to internal workspaces and creates one from its name', async () => {
  vi.mocked(api).mockImplementation(async (path: string) => (path.includes('/runs') ? [] : data))
  render(<ProjectsPage />)
  expect(await screen.findByRole('heading', { name: '数学' })).toBeTruthy()
  expect(screen.queryByText('外部绑定')).toBeNull()
  fireEvent.change(screen.getByLabelText('当前工作区'), { target: { value: 'internal' } })
  expect(selectWorkspace).toHaveBeenCalledWith('internal', '/projects')
  fireEvent.click(screen.getByRole('button', { name: '新建工作区' }))
  fireEvent.change(screen.getByLabelText('工作区名称'), { target: { value: '新课程' } })
  fireEvent.click(screen.getByRole('button', { name: '创建并进入' }))
  await waitFor(() => expect(saveWorkspace).toHaveBeenCalledWith({ name: '新课程' }))
  await waitFor(() => expect(selectWorkspace).toHaveBeenCalledWith('created', '/projects'))
})

it('loads a saved plan link without creating a duplicate, and archived projects stay read-only', async () => {
  query.set('plan', '1')
  query.set('draft', 'used')
  const archived = {
    ...data,
    projects: data.projects.map(p => ({ ...p, archived: 1 })),
    draft: { project: 'math' },
  }
  vi.mocked(api).mockImplementation(async (path: string) =>
    path.includes('/runs') ? [] : archived
  )
  render(<ProjectsPage />)
  expect(await screen.findByRole('button', { name: '恢复项目' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: '添加计划' })).toBeNull()
  expect(api).toHaveBeenCalledWith('?draft=used')
})

it('prepares a daily project from a main thread only after confirmation', async () => {
  render(
    <TaskEditor data={data} initialTask="核对课件" source="branch-a" busy={false} save={save} />
  )
  expect(api).not.toHaveBeenCalled()
  expect(screen.queryByText(/笔记\.md/)).toBeNull()
  expect(screen.queryByText(/已归档\.md/)).toBeNull()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: '创建项目并启用计划' }))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '',
      'POST',
      expect.objectContaining({
        name: '核对课件',
        source: 'branch-a',
        plan: expect.objectContaining({
          files: ['shared'],
          clock: '09:00',
          gap_hours: 4,
          weekday: null,
        }),
      })
    )
  )
})

it('allows weekly plans and drops private attachments on reassignment', async () => {
  render(
    <TaskEditor data={data} initialProject="math" initialTask="检查" busy={false} save={save} />
  )
  fireEvent.click(screen.getByLabelText(/笔记\.md/))
  fireEvent.change(screen.getByLabelText(/所属项目/), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText(/所属项目/), { target: { value: 'math' } })
  fireEvent.change(screen.getByLabelText(/周期/), { target: { value: '1' } })
  fireEvent.click(screen.getByRole('button', { name: '启用计划' }))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/items/math/plans',
      'POST',
      expect.objectContaining({
        files: [],
        weekday: 1,
      })
    )
  )
})

it('retains an edited draft for save-as and sends its original revision', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    ...shared,
    body: '旧稿',
    selected: 1,
    history: [{ version: 1, created: 1, author: 'user' }],
  })
  render(<FileEditor project={null} original={shared} readOnly={false} busy={false} save={save} />)
  const editor = await screen.findByRole('textbox', { name: '文档内容' })
  fireEvent.change(editor, { target: { value: '我的修订' } })
  fireEvent.click(screen.getByRole('button', { name: '保存新版' }))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/files',
      'PUT',
      expect.objectContaining({
        file_id: 'shared',
        version: 1,
        body: '我的修订',
      })
    )
  )
  fireEvent.click(screen.getByRole('button', { name: '另存为' }))
  expect(screen.getByDisplayValue('我的修订')).toBeTruthy()
  expect(screen.getByDisplayValue('副本-课堂讲义.md')).toBeTruthy()
})

const route = '/sessions/life_A/plans'
const activePlan = {
  id: 'weekly',
  session_id: 'life_A',
  name: '整理笔记',
  instruction: '总结本周进度',
  clock: '19:30',
  timezone: 'Asia/Shanghai',
  weekday: 1,
  project: 'math',
  enabled: true,
  gap_hours: 5,
  next: 12345,
}

function sessionApi(plans: unknown[] = [], draft?: unknown) {
  vi.mocked(api).mockImplementation(async (path: string, method?: string) => {
    if (method) return { status: 'ok', id: 'saved' }
    if (path.startsWith('/selection?'))
      return { projects: data.projects, archived: false, project: 'math' }
    if (path.startsWith(route)) return { plans, draft }
    throw Error('意外请求 ' + path)
  })
}

it('keeps a scheduled task on its originating conversation and makes the project optional', async () => {
  sessionApi()
  render(<ConversationSchedules sessionId="life_A" projectId="math" onClose={vi.fn()} />)
  const selector = await screen.findByLabelText(/工作项目/)
  expect((selector as HTMLSelectElement).value).toBe('math')
  fireEvent.change(selector, { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: '自习' } })
  fireEvent.change(screen.getByLabelText('执行内容'), { target: { value: '讨论昨天的例题' } })
  fireEvent.click(screen.getByText('确认并启用'))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      route,
      'POST',
      expect.objectContaining({
        project: '',
        name: '自习',
        instruction: '讨论昨天的例题',
        execution_policy: 'auto',
        weekday: null,
        gap_hours: 4,
      })
    )
  )
  expect(api).not.toHaveBeenCalledWith('', 'POST', expect.anything())
})

it('previews the proposal in the side panel without assigning a different project or posting automatically', async () => {
  sessionApi([], { ...activePlan, id: 'token', project: '', execution_policy: 'full' })
  render(
    <ConversationSchedules
      sessionId="life_A"
      draft="token"
      projectId="math"
      embedded
      onClose={vi.fn()}
    />
  )
  expect(await screen.findByDisplayValue('每周一')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByDisplayValue('无项目')).toBeTruthy()
  expect(api).toHaveBeenCalledWith(route + '?draft=token')
  expect(api).not.toHaveBeenCalledWith(route, 'POST', expect.anything())
  const policy = screen.getByLabelText(/代码执行审批策略/)
  expect(policy).toHaveValue('auto')
  expect(screen.getByDisplayValue('自动审批')).toBeTruthy()
  fireEvent.change(policy, { target: { value: 'full' } })
  expect(screen.getByText(/以运行 DT 的账户权限读写项目外的文件/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText(/工作项目/), { target: { value: 'math' } })
  fireEvent.click(screen.getByText('确认并启用'))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      route,
      'POST',
      expect.objectContaining({
        project: 'math',
        draft: 'token',
        execution_policy: 'full',
        clock: '19:30',
        weekday: 1,
        timezone: 'Asia/Shanghai',
      })
    )
  )
  expect(await screen.findByText('任务已启用。')).toBeTruthy()
  expect(api).toHaveBeenCalledWith(route)
})

it('keeps plan permissions independent of the active project and confirms deletion', async () => {
  sessionApi([{ ...activePlan, execution_policy: 'deny' }])
  render(<ConversationSchedules sessionId="life_A" projectId="" embedded onClose={vi.fn()} />)
  fireEvent.click(await screen.findByText('编辑'))
  expect(screen.getByDisplayValue('数学')).toBeTruthy()
  expect(screen.getByLabelText(/代码执行审批策略/)).toHaveValue('deny')
  fireEvent.change(screen.getByLabelText('执行时间'), { target: { value: '09:15' } })
  fireEvent.click(screen.getByText('保存修改'))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      route + '/weekly',
      'PUT',
      expect.objectContaining({
        clock: '09:15',
        execution_policy: 'deny',
        project: 'math',
        gap_hours: 5,
      })
    )
  )
  fireEvent.click(await screen.findByText('暂停'))
  await waitFor(() => expect(api).toHaveBeenCalledWith(route + '/weekly/pause', 'POST'))
  fireEvent.click(await screen.findByText('删除'))
  expect(api).not.toHaveBeenCalledWith(route + '/weekly/cancel', 'POST')
  fireEvent.click(screen.getByText('确认删除'))
  await waitFor(() => expect(api).toHaveBeenCalledWith(route + '/weekly/cancel', 'POST'))
})

it('navigates nested project folders, preserves paths and tracks the version when moving a file', async () => {
  const tree = {
    ...data,
    folders: [
      { project: 'math', name: '习题' },
      { project: 'math', name: '习题/复习' },
    ],
    files: [{ ...shared, id: 'ex', name: '习题/复习/题目.md', version: 4, project: 'math' }],
  }
  vi.mocked(api).mockImplementation(async (path: string) => (path.includes('/runs') ? [] : tree))
  render(<ProjectsPage />)
  expect(await screen.findByText('习题')).toBeTruthy()
  expect(screen.queryByText('题目.md')).toBeNull()
  expect(screen.queryByRole('button', { name: '新建计划' })).toBeNull()
  fireEvent.click(screen.getByText('习题'))
  fireEvent.click(screen.getByText('复习'))
  fireEvent.click(screen.getByText('新建文档'))
  expect(screen.getByDisplayValue('习题/复习/')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('关闭'))
  fireEvent.click(screen.getByLabelText('移动或重命名 题目.md'))
  fireEvent.change(screen.getByLabelText(/新路径/), { target: { value: '新目录/错题.md' } })
  fireEvent.click(screen.getByText('保存新路径'))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/files/ex/move', 'POST', {
      version: 4,
      name: '新目录/错题.md',
    })
  )
})

it('keeps file recovery separate from project deletion and only deletes archived projects after confirmation', async () => {
  const archived = { ...data, projects: data.projects.map(p => ({ ...p, archived: 1 })) }
  let deleted = false
  vi.mocked(api).mockImplementation(async (path: string, method?: string) => {
    if (path.includes('/runs')) return []
    if (method === 'DELETE') deleted = true
    return deleted ? { ...data, projects: [] } : archived
  })
  render(<ProjectsPage />)
  expect(await screen.findByText('回收站')).toBeTruthy()
  expect(screen.queryByText('永久删除项目')).toBeNull()
  fireEvent.click(screen.getByText('回收站'))
  expect(screen.getByText('已归档.md')).toBeTruthy()
  fireEvent.click(screen.getByText('归档区'))
  expect(screen.getByRole('link', { name: '管理全部归档对话' }).getAttribute('href')).toBe(
    '/settings/archive'
  )
  expect(screen.queryByText('新建文件夹')).toBeNull()
  fireEvent.click(screen.getByText('永久删除项目'))
  expect(api).not.toHaveBeenCalledWith('/items/math', 'DELETE', expect.anything())
  fireEvent.click(screen.getByText('确认永久删除项目'))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/items/math', 'DELETE', { revision: 1 }))
  expect(await screen.findByText('暂无归档项目')).toBeTruthy()
  expect(vi.mocked(api).mock.calls.filter(([path]) => path === '/items/math/runs')).toHaveLength(1)
})

it('loads archived chats only on demand and restores them using session controls', async () => {
  query.set('archive', '1')
  vi.mocked(api).mockResolvedValue(data)
  vi.mocked(listAllSessions)
    .mockResolvedValueOnce([
      {
        session_id: 'old',
        title: '讨论微分方程',
        preferences: { archived: true },
      } as SessionSummary,
      { session_id: 'live', title: '未归档', preferences: {} } as SessionSummary,
    ])
    .mockResolvedValue([])
  render(<ProjectsPage />)
  const toggle = await screen.findByText('本工作区的归档对话')
  expect(listAllSessions).not.toHaveBeenCalled()
  fireEvent.click(toggle)
  expect(await screen.findByText('讨论微分方程')).toBeTruthy()
  expect(screen.queryByText('未归档')).toBeNull()
  fireEvent.click(screen.getByText('恢复对话'))
  await waitFor(() =>
    expect(updateSessionOrganization).toHaveBeenCalledWith('old', { archived: false })
  )
  expect(await screen.findByText('暂无归档对话。')).toBeTruthy()
})

it('signals the owning session after a successful manual run', async () => {
  sessionApi([activePlan])
  const refresh = vi.fn()
  window.addEventListener('dt:session-plan-complete', refresh)
  try {
    render(<ConversationSchedules sessionId="life_A" onClose={vi.fn()} />)
    fireEvent.click(await screen.findByText('立即执行'))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(refresh.mock.calls[0][0].detail).toEqual({ sessionId: 'life_A' })
  } finally {
    window.removeEventListener('dt:session-plan-complete', refresh)
  }
})
