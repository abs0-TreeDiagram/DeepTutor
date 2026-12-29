import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import BackgroundManager from '@/features/forest/BackgroundManager'
import ConfirmedMemory from '@/features/forest/ConfirmedMemory'
import KnowledgeForest from '@/features/forest/KnowledgeForest'
import {
  indexForest,
  historyBySeason,
  seasonLabel,
  dateBoundary,
  type Forest,
  type ForestNode,
} from '@/features/forest/forest'
import { layoutForest, connections } from '@/features/forest/layout'
import { requestJson } from '@/shared/api/client'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'zh' }, t: (value: string) => value }),
}))
vi.mock('@/shared/api/client', () => ({ requestJson: vi.fn() }))
vi.mock('@/hooks/useLLMOptions', () => ({
  useLLMOptions: () => ({
    options: [
      {
        profile_id: 'p1',
        model_id: 'm2',
        model: 'sample-model',
        model_name: 'Sample',
        profile_name: 'Personal',
        provider: 'openai',
      },
    ],
    activeDefault: null,
    loading: false,
    error: false,
    refresh: vi.fn(),
  }),
}))

const fetchData = vi.mocked(requestJson)
const node = (
  id: string,
  region: string,
  name: string,
  parent_id: string | null = null,
  topic_id = id
): ForestNode => ({ id, topic_id, name, parent_id, region, self_report: '', summary: '' })

function fixture(): Forest {
  return {
    revision: 7,
    nodes: [
      node('an', '基础数学', '分析'),
      node('tp', '基础数学', '拓扑学'),
      node('compact', '基础数学', '紧致性', 'tp'),
      node('comp', '基础数学', '紧致性', 'an', 'compact'),
      { ...node('series', '基础数学', '傅里叶级数', 'an'), self_report: '学过周期函数展开' },
      node('thm', '基础数学', '收敛定理', 'series'),
      node('eq', '应用数学', '偏微分方程'),
      node('heat', '应用数学', '热方程', 'eq'),
    ],
    relations: [
      { id: '1', from_id: 'series', to_id: 'heat', label: '用于求解', detail: '正弦展开' },
      { id: '2', from_id: 'tp', to_id: 'eq', label: '背景', detail: '空间' },
    ],
    activities: [
      {
        id: 'r1',
        topic_id: 'series',
        at: dateBoundary('2026-09-21')!,
        note: '回答了级数问题',
        source: '对话',
        message_id: '5',
      },
      {
        id: 'r2',
        topic_id: 'compact',
        at: dateBoundary('2026-12-21')!,
        note: '练习',
        source: '精通之路',
      },
      {
        id: 'r3',
        topic_id: 'compact',
        at: dateBoundary('2027-01-15')!,
        note: '复习',
        source: '精通之路',
      },
    ],
    settings: { background: true, preferences: true, personal: false, auto: false },
    conversation: [],
    profile: [],
    draft: null,
    can_undo: false,
  }
}

beforeEach(() => {
  fetchData.mockReset()
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value() {
        this.setAttribute('open', '')
      },
    },
    close: {
      configurable: true,
      value() {
        this.removeAttribute('open')
      },
    },
  })
})

describe('forest view model', () => {
  it('keeps repeated positions distinct and bundles directional links at panorama scale', () => {
    const index = indexForest(fixture())
    const map = layoutForest(index, { kind: 'all' })
    expect(map.tiles).toHaveLength(2)
    expect(index.positions.get('compact')).toHaveLength(2)
    expect(map.markers.get('comp')?.x).not.toBe(map.markers.get('compact')?.x)
    const { arcs } = connections(index, map, '', true)
    expect(arcs.find(a => a.shared)).toBeDefined()
    expect(arcs.find(a => !a.shared)?.count).toBe(2)
    const focus = connections(index, map, 'series', true)
    expect(focus.arcs).toHaveLength(1)
    expect(focus.neighbours.has('heat')).toBe(true)
    expect(focus.neighbours.has('compact')).toBe(false)
    expect(map.markers.has('thm')).toBe(false)
    expect(layoutForest(index, { kind: 'branch', id: 'series' }).markers.has('thm')).toBe(true)
  })

  it('reveals all children even when a tree is too large to expand in the overview', () => {
    const data = fixture()
    for (let i = 0; i < 26; i++) data.nodes.push(node(String(i), '基础数学', '概念' + i, 'tp'))
    const index = indexForest(data)
    expect(layoutForest(index, { kind: 'all' }).overflow.get('tp')).toBe(20)
    const all = layoutForest(index, { kind: 'branch', id: 'tp' })
    expect(all.markers.size).toBe(28)
    expect(
      [...all.markers.values()].every(
        p => p.x > 0 && p.x < all.width && p.y > 0 && p.y < all.height
      )
    ).toBe(true)
  })

  it('sorts only actual activities by the season of learning and joins winter across January', () => {
    const grouped = historyBySeason(fixture().activities)
    expect([...grouped.keys()].map(key => seasonLabel(key, zh => zh))).toEqual([
      '2026 冬',
      '2026 秋',
    ])
    expect([...grouped.values()][0].map(n => n.id)).toEqual(['r3', 'r2'])
    expect(dateBoundary('')).toBeUndefined()
    expect(dateBoundary('2026-04-21', true)! - dateBoundary('2026-04-21')!).toEqual(86399)
  })
})

describe('knowledge forest', () => {
  it('opens the addressed topic from a memory layer', async () => {
    fetchData.mockResolvedValueOnce(fixture())
    render(<KnowledgeForest initialNodeId="series" />)
    expect(await screen.findByText('学过周期函数展开')).toBeVisible()
  })

  it('shows confirmed activity evidence on demand and links the exact topic', async () => {
    fetchData
      .mockResolvedValueOnce({
        total: 1,
        rows: [
          {
            kind: 'activity',
            id: 'item',
            node_id: 'series',
            title: '分析 › 傅里叶级数',
            text: '学习正弦展开',
            at: dateBoundary('2026-11-20'),
            enabled: true,
          },
        ],
      })
      .mockResolvedValueOnce({ messages: [{ role: 'user', content: '原始问题' }] })
    render(<ConfirmedMemory layer="L2" />)
    expect(await screen.findByText('学习正弦展开')).toBeVisible()
    expect(screen.getByRole('link', { name: '分析 › 傅里叶级数' })).toHaveAttribute(
      'href',
      '/memory/forest?node=series'
    )
    expect(fetchData).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '查看原文' }))
    expect(await screen.findByText('原始问题')).toBeVisible()
    expect(fetchData.mock.calls[1][0]).toBe('/api/memory/forest/source/item')
  })

  it('shows distinct confirmed background categories and personal access status', async () => {
    fetchData.mockResolvedValueOnce({
      total: 2,
      rows: [
        { kind: 'preference', id: 'p', text: '先讲例子', enabled: true },
        { kind: 'personal', id: 'b', text: '个人条目', enabled: false },
      ],
    })
    render(<ConfirmedMemory layer="L3" />)
    expect(await screen.findByText('先讲例子')).toBeVisible()
    expect(screen.getByText('未授权导师使用')).toBeVisible()
    expect(screen.queryByRole('button', { name: '查看原文' })).toBeNull()
  })
  it('keeps evidence accessible while a background draft blocks manual changes', async () => {
    fetchData.mockResolvedValueOnce({
      ...fixture(),
      can_undo: true,
      draft: [{ action: 'add', kind: 'profile', title: '学习习惯', detail: '定期复习' }],
    })
    render(<KnowledgeForest />)
    fireEvent.click(await screen.findByRole('button', { name: '基础数学 / 分析 / 傅里叶级数' }))
    expect(screen.getByRole('button', { name: '新建知识树' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '编辑' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '撤销' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看原文' })).toBeEnabled()
  })

  it('filters activities without hiding trees or self-reports and loads sources only when requested', async () => {
    fetchData
      .mockResolvedValueOnce(fixture())
      .mockResolvedValueOnce({ messages: [{ role: 'user', content: '原始问题' }] })
    render(<KnowledgeForest />)
    fireEvent.click(await screen.findByRole('button', { name: '基础数学 / 分析 / 傅里叶级数' }))
    expect(screen.getByText('学过周期函数展开')).toBeVisible()
    expect(screen.getByText('正弦展开')).toBeVisible()
    expect(fetchData).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '查看原文' }))
    expect(await screen.findByText('原始问题')).toBeVisible()
    expect(fetchData).toHaveBeenLastCalledWith('/api/memory/forest/source/r1', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: '2026 冬' }))
    expect(screen.queryByText('回答了级数问题')).not.toBeInTheDocument()
    expect(screen.getByText('学过周期函数展开')).toBeVisible()
    expect(screen.getByRole('button', { name: '应用数学 / 偏微分方程 / 热方程' })).toBeVisible()
    expect(screen.queryByText('背景了解')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /展开分支/ }))
    expect(
      screen.getByRole('button', { name: '基础数学 / 分析 / 傅里叶级数 / 收敛定理' })
    ).toBeVisible()
  })

  it('creates a tree without a timestamp or a model conversation', async () => {
    const empty = { ...fixture(), nodes: [], relations: [], activities: [] }
    fetchData
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ ...empty, revision: 8, nodes: [node('new', '外语', '法语')] })
    render(<KnowledgeForest />)
    fireEvent.click(await screen.findByRole('button', { name: '创建第一棵树' }))
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '法语' } })
    fireEvent.change(screen.getByLabelText('区域'), { target: { value: '外语' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByRole('button', { name: '外语 / 法语' })).toBeVisible()
    expect(JSON.parse(String(fetchData.mock.calls[1][1]?.body))).toEqual({
      action: 'create_node',
      revision: 7,
      name: '法语',
      parent_id: null,
      region: '外语',
      self_report: '',
    })
  })

  it('excludes descendants from move destinations and allows navigating shared topics', async () => {
    fetchData.mockResolvedValueOnce(fixture())
    render(<KnowledgeForest />)
    fireEvent.click(await screen.findByRole('button', { name: '基础数学 / 拓扑学 / 紧致性' }))
    const sidebar = within(screen.getByRole('complementary'))
    fireEvent.click(sidebar.getByRole('button', { name: '基础数学 / 分析 / 紧致性' }))
    expect(sidebar.getByText('基础数学 / 分析 / 紧致性')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '基础数学 / 分析' }))
    fireEvent.click(sidebar.getByRole('button', { name: '编辑' }))
    const select = within(sidebar.getByLabelText('上一级'))
    expect(select.queryByRole('option', { name: /收敛定理/ })).not.toBeInTheDocument()
    expect(select.getByRole('option', { name: '基础数学 / 拓扑学' })).toBeInTheDocument()
  })
})

describe('settings-only background interview', () => {
  it('offers optional scope replies, preserves unsent text and stops without another prompt', async () => {
    const data = fixture()
    fetchData
      .mockResolvedValueOnce({ ...data, follow_up: 'offer' })
      .mockResolvedValueOnce({ ...data, revision: 8, follow_up: 'scope' })
      .mockResolvedValueOnce({ ...data, revision: 9 })
    render(<BackgroundManager onClose={() => {}} />)
    const input = await screen.findByLabelText('补充背景')
    fireEvent.change(input, { target: { value: '暂未发出的补充' } })
    fireEvent.click(screen.getByRole('button', { name: '愿意细分' }))
    expect(await screen.findByRole('button', { name: '稍作提醒' })).toBeVisible()
    expect(input).toHaveValue('暂未发出的补充')
    fireEvent.click(screen.getByRole('button', { name: '先到这里' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '先到这里' })).toBeNull())
    expect(fetchData.mock.calls.slice(1).map(([, args]) => JSON.parse(String(args?.body)))).toEqual(
      [
        { revision: 7, action: 'chat', message: '愿意细分' },
        { revision: 8, action: 'finish_scope' },
      ]
    )
  })

  it('edits a draft before independently confirming interview and activity records', async () => {
    const data: Forest = {
      ...fixture(),
      draft: [
        { action: 'add', kind: 'node', title: '分析', detail: '学过' },
        { action: 'add', kind: 'activity', title: '学习经历', detail: '讨论极限' },
      ],
    }
    fetchData
      .mockResolvedValueOnce(data)
      .mockResolvedValueOnce({ ...data, revision: 8 })
      .mockResolvedValueOnce({ ...data, revision: 9, draft: data.draft!.slice(1) })
    render(<BackgroundManager onClose={() => {}} />)
    fireEvent.click((await screen.findAllByRole('button', { name: '编辑' }))[0])
    fireEvent.change(screen.getByLabelText('修改草案内容'), { target: { value: '熟悉定义' } })
    expect(screen.getByRole('button', { name: '仅保存背景' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '更新草案' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '仅保存背景' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '仅保存背景' }))
    expect(await screen.findByText('确认保存 · 1')).toBeVisible()
    expect(fetchData.mock.calls.slice(1).map(([, args]) => JSON.parse(String(args?.body)))).toEqual(
      [
        { revision: 7, action: 'edit_draft', index: 0, text: '熟悉定义' },
        { revision: 8, action: 'confirm', scope: 'interview' },
      ]
    )
  })

  it('shows maintenance failures and locally checks the source of a past activity', async () => {
    const data: Forest = {
      ...fixture(),
      maintenance: { processed: 8, queued: 2, error: '模型请求失败' },
    }
    fetchData.mockResolvedValueOnce(data).mockResolvedValueOnce({
      ...data,
      revision: 8,
      activities: [{ ...data.activities[0], stale: true }],
    })
    render(<BackgroundManager onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '授权与维护' }))
    expect(screen.getByRole('alert')).toHaveTextContent('模型请求失败')
    expect(screen.getByText('已处理 8 轮，待核对 2 轮。')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '核对来源' }))
    expect(await screen.findByRole('button', { name: '移除旧足迹并允许补录' })).toBeVisible()
    expect(JSON.parse(String(fetchData.mock.calls[1][1]?.body))).toEqual({
      revision: 7,
      action: 'verify',
    })
  })

  it('changes the interview model without sending the typed message and can reset to default', async () => {
    const data = fixture()
    const selection = { profile_id: 'p1', model_id: 'm2' }
    const selected = { ...data, revision: 8, interview_model: selection }
    fetchData
      .mockResolvedValueOnce(data)
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce({ ...data, revision: 9, interview_model: null })
    render(<BackgroundManager onClose={() => {}} />)
    const input = await screen.findByLabelText('补充背景')
    fireEvent.change(input, { target: { value: '还没输入完' } })
    const picker = within(screen.getByRole('group', { name: '背景了解模型' }))
    fireEvent.click(picker.getByRole('button', { name: 'Select model' }))
    // jsdom treats the native popover as hidden even after opening it.
    fireEvent.click(picker.getByRole('button', { name: 'Sample | Personal', hidden: true }))
    expect(await picker.findByText('sample-model')).toBeInTheDocument()
    expect(input).toHaveValue('还没输入完')
    fireEvent.click(picker.getByRole('button', { name: 'Select model' }))
    fireEvent.click(
      picker.getByRole('button', {
        name: 'Use the active default model from Settings',
        hidden: true,
      })
    )
    expect(await picker.findByText('System default')).toBeInTheDocument()
    expect(fetchData.mock.calls.slice(1).map(([, args]) => JSON.parse(String(args?.body)))).toEqual(
      [
        { revision: 7, action: 'set_interview_model', llm_selection: selection },
        { revision: 8, action: 'set_interview_model', llm_selection: null },
      ]
    )
  })

  it('holds text and quick replies when a saved interview model disappears', async () => {
    fetchData.mockResolvedValueOnce({
      ...fixture(),
      follow_up: 'scope',
      interview_model: { profile_id: 'p1', model_id: 'gone' },
    })
    render(<BackgroundManager onClose={() => {}} />)
    const input = await screen.findByLabelText('补充背景')
    fireEvent.change(input, { target: { value: '未发送' } })
    expect(screen.getByText('原模型已不可用，请重新选择。')).toBeVisible()
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '需要讲解' })).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(fetchData).toHaveBeenCalledTimes(1)
    expect(input).toHaveValue('未发送')
  })

  it('sends a conversation separately, discards one change and confirms with the new revision', async () => {
    const data = fixture()
    const draft: Forest = {
      ...data,
      revision: 8,
      conversation: [{ role: 'assistant', content: '请核对' }],
      draft: [
        { action: 'add', kind: 'node', title: '周期函数', detail: '已有知识' },
        { action: 'add', kind: 'profile', title: '晚间学习', detail: '习惯' },
      ],
    }
    fetchData
      .mockResolvedValueOnce(data)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce({ ...draft, revision: 9, draft: draft.draft!.slice(0, 1) })
      .mockResolvedValueOnce({ ...draft, revision: 10, draft: null, can_undo: true })
    render(<BackgroundManager onClose={() => {}} />)
    const input = await screen.findByLabelText('补充背景')
    fireEvent.change(input, { target: { value: '周期函数' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(fetchData).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    expect(input).toHaveValue('')
    expect(await screen.findByText('请核对')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '移除修改 晚间学习' }))
    fireEvent.click(await screen.findByRole('button', { name: /确认保存 · 1/ }))
    expect(await screen.findByRole('button', { name: '撤销上次修改' })).toBeVisible()
    expect(fetchData.mock.calls.slice(1).map(([, args]) => JSON.parse(String(args?.body)))).toEqual(
      [
        { revision: 7, action: 'chat', message: '周期函数' },
        { revision: 8, action: 'discard', index: 1 },
        { revision: 9, action: 'confirm' },
      ]
    )
  })

  it('keeps personal information private when enabling maintenance and uses local dates for imports', async () => {
    const data = fixture()
    const settings = { ...data.settings, auto: true }
    fetchData
      .mockResolvedValueOnce(data)
      .mockResolvedValueOnce({ ...data, revision: 8, settings })
      .mockResolvedValueOnce({ ...data, revision: 9, settings, has_more: true })
    render(<BackgroundManager onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '授权与维护' }))
    expect(screen.getByLabelText('个人信息')).not.toBeChecked()
    fireEvent.click(screen.getByLabelText('空闲时自动整理新增对话'))
    await waitFor(() => expect(screen.getByLabelText('空闲时自动整理新增对话')).toBeChecked())
    fireEvent.click(screen.getByRole('button', { name: '补录对话' }))
    fireEvent.change(screen.getByLabelText('补录主题'), { target: { value: '分析' } })
    fireEvent.change(screen.getByLabelText('从'), { target: { value: '2026-02-20' } })
    fireEvent.change(screen.getByLabelText('至'), { target: { value: '2026-11-20' } })
    fireEvent.click(screen.getByRole('button', { name: '整理一批记录' }))
    expect(await screen.findByRole('button', { name: '继续整理' })).toBeVisible()
    expect(fetchData.mock.calls.slice(1).map(([, args]) => JSON.parse(String(args?.body)))).toEqual(
      [
        { revision: 7, action: 'settings', settings },
        {
          revision: 8,
          action: 'organize',
          query: '分析',
          since: dateBoundary('2026-02-20'),
          until: dateBoundary('2026-11-20', true),
        },
      ]
    )
  })
})
