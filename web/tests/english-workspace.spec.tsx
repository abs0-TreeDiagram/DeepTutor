import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { EnglishWorkspace } from '@/components/space/learning/english/Workspace'
import { initI18n } from '@/i18n/init'
import type { Article, Entry, Reading, Shelf } from '@/lib/english'

initI18n('zh')

const api = vi.hoisted(() => ({
  loadShelf: vi.fn(),
  loadReading: vi.fn(),
  act: vi.fn(),
  englishRequest: vi.fn(),
}))
vi.mock('@/lib/english', () => api)
vi.mock('@/components/chat/home/ModelSelector', () => ({ default: () => null }))
vi.mock('@/hooks/useLLMOptions', () => ({ useLLMOptions: () => ({}) }))
vi.mock('@/components/common/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}))

const article: Article = {
  id: 'a',
  kind: 'sample',
  title: 'The river',
  url: '',
  note: '',
  word_count: 8,
  created_at: 100,
}
const sentence = 'They rely on the river for drinking water.'
const reading: Reading = { ...article, text: sentence, messages: [], matches: ['e'] }
const entry: Entry = {
  id: 'e',
  phrase: 'rely on',
  meaning: '依赖',
  paused: false,
  next_at: 200,
  history: [
    {
      article_id: 'b',
      title: 'Earlier essay',
      at: 95,
      sentence: 'Farmers rely on rainfall.',
      event: 'lookup',
    },
  ],
}
const shelf: Shelf = {
  course: {
    id: 'english',
    title: '读写',
    interests: 'science',
    archived: false,
    updated_at: 100,
    article_count: 1,
    term_count: 1,
    revision: 1,
    llm_selection: null,
  },
  articles: [article],
  entries: [entry],
  writings: [],
}

beforeEach(() => {
  api.loadShelf.mockReset().mockResolvedValue(shelf)
  api.loadReading.mockReset().mockResolvedValue(reading)
  api.act.mockReset()
  api.englishRequest.mockReset()
})

async function open() {
  render(<EnglishWorkspace courseId="english" />)
  await screen.findByText('读写')
}
async function click(name: string | RegExp) {
  const button = await screen.findByRole('button', { name })
  await act(async () => {
    fireEvent.click(button)
  })
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
function select(quote: string) {
  const element = screen.getByText(sentence)
  const range = document.createRange()
  range.setStart(element.firstChild!, sentence.indexOf(quote))
  range.setEnd(element.firstChild!, sentence.indexOf(quote) + quote.length)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.mouseUp(element)
}

it('keeps encounters hidden until requested and never treats an article visit as recall', async () => {
  await open()
  await click(/开始阅读/)
  expect(screen.getByText(sentence)).toBeInTheDocument()
  expect(screen.queryByText(entry.meaning)).toBeNull()
  expect(screen.queryByText(entry.phrase)).toBeNull()
  expect(document.querySelector('mark')).toBeNull()
  expect(api.act).not.toHaveBeenCalled()
  await click('回看重逢')
  expect(screen.getByText(entry.meaning)).toBeInTheDocument()
  expect(screen.getByText(entry.history[0].sentence)).toBeInTheDocument()
  expect(api.act).not.toHaveBeenCalled()
  api.act.mockResolvedValue({ ...shelf, reading })
  await click('想起来了')
  expect(api.act).toHaveBeenCalledWith(shelf.course, {
    action: 'remembered',
    entry_id: 'e',
    article_id: 'a',
  })
  expect(screen.getByText('已记下这次回想。')).toBeInTheDocument()
})

it('uses the selected paragraph for lookup, allows undo on new terms and keeps the quote for discussion', async () => {
  await open()
  await click(/开始阅读/)
  select('drinking water')
  const added = { ...entry, id: 'n', phrase: 'drinking water', meaning: '饮用水' }
  const answer = '在这里指可供饮用的水。'
  const advanced = { ...shelf.course, revision: 2 }
  api.act.mockResolvedValueOnce({
    ...shelf,
    course: advanced,
    entries: [added, entry],
    entry_id: 'n',
    answer,
    reading,
  })
  await click('查阅')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'lookup',
    quote: 'drinking water',
    context: sentence,
    article_id: 'a',
  })
  expect(screen.getByText(answer)).toBeInTheDocument()
  api.act.mockResolvedValueOnce(shelf)
  await click('撤销收录')
  expect(api.act).toHaveBeenLastCalledWith(advanced, { action: 'remove_term', entry_id: 'n' })
  expect(screen.queryByText('撤销收录')).toBeNull()
  await click('继续追问')
  change('向导师提问', '为什么这样用？')
  api.act.mockResolvedValueOnce({
    ...shelf,
    reading: { ...reading, messages: [{ role: 'assistant', quote: '', content: '这里作定语。' }] },
  })
  await click('发送')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'ask',
    quote: 'drinking water',
    context: sentence,
    article_id: 'a',
    question: '为什么这样用？',
  })
  expect(screen.getByText('这里作定语。')).toBeInTheDocument()
})

it('searches past contexts, pauses a term and confirms removal', async () => {
  await open()
  await click('我的积累')
  change('搜索积累', 'missing')
  expect(screen.queryByText(entry.phrase)).toBeNull()
  change('搜索积累', 'rainfall')
  await click(/rely on/)
  api.act.mockResolvedValueOnce({ ...shelf, entries: [{ ...entry, paused: true }] })
  await click('暂停安排')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, { action: 'pause', entry_id: 'e' })
  expect(screen.getByRole('button', { name: '恢复安排' })).toBeInTheDocument()
  await click(/删除积累/)
  expect(api.act).toHaveBeenCalledTimes(1)
  api.act.mockResolvedValueOnce({ ...shelf, entries: [] })
  await click('删除')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, { action: 'remove_term', entry_id: 'e' })
})

it('keeps exact line breaks when asking about a selection that spans paragraphs', async () => {
  api.loadReading.mockResolvedValueOnce({ ...reading, text: 'First paragraph.\nSecond paragraph.' })
  await open()
  await click(/开始阅读/)
  const range = document.createRange()
  const first = screen.getByText('First paragraph.')
  const last = screen.getByText('Second paragraph.')
  range.setStart(first.firstChild!, 6)
  range.setEnd(last.firstChild!, 6)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.mouseUp(last)
  await click('追问')
  change('向导师提问', '两段如何衔接？')
  api.act.mockRejectedValueOnce(new Error('未发送'))
  await click('发送')
  expect(api.act).toHaveBeenCalledWith(
    shelf.course,
    expect.objectContaining({ quote: 'paragraph.\nSecond' })
  )
  expect(screen.getByLabelText('向导师提问')).toHaveValue('两段如何衔接？')
})

it('keeps draft text local, passes the selected expression to help, and saves feedback only by request', async () => {
  await open()
  await click('写作与翻译')
  await click('中译英')
  const topic = '这座城市依赖河流。'
  const text = 'The city 依赖 the river.'
  change('题目或原文', topic)
  change('译文', text)
  await click('我的积累')
  await click('写作与翻译')
  expect(screen.getByLabelText('题目或原文')).toHaveValue(topic)
  const editor = screen.getByLabelText('译文') as HTMLTextAreaElement
  expect(editor).toHaveValue(text)
  editor.setSelectionRange(9, 11)
  await click('问表达')
  expect(screen.getByLabelText('想表达什么？')).toHaveValue('依赖')
  expect(api.act).not.toHaveBeenCalled()
  api.act.mockResolvedValueOnce({ ...shelf, answer: '可以用 relies on。', entry_id: 'e' })
  await click('询问表达')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'help',
    topic,
    text,
    question: '依赖',
  })
  expect(screen.getByText('可以用 relies on。')).toBeInTheDocument()
  expect(editor).toHaveValue(text)
  const revision = {
    id: 'v',
    topic,
    text: text.replace('依赖', 'relies on'),
    feedback: '动词和主语保持了一致。',
    created_at: 105,
  }
  change('译文', revision.text)
  api.act.mockResolvedValueOnce({ ...shelf, writings: [revision], answer: revision.feedback })
  await click('批改并保存')
  expect(api.act).toHaveBeenLastCalledWith(
    shelf.course,
    expect.objectContaining({ action: 'feedback', topic, text: revision.text })
  )
  expect(screen.getByText(revision.feedback)).toBeInTheDocument()
  await click(/版本记录 · 1/)
  await click(/已批改/)
  expect(screen.getByText(revision.feedback)).toBeInTheDocument()
  await click('新练习')
  expect(editor).toHaveValue(revision.text)
  await click('替换草稿')
  expect(editor).toHaveValue('')
  expect(api.act).toHaveBeenCalledTimes(2)
})

it('generates a topic without revealing suggested expressions or auto-submitting a draft', async () => {
  await open()
  await click('写作与翻译')
  await click('请导师出题')
  change('选题偏好', '大学生活')
  api.act.mockResolvedValueOnce({ ...shelf, topic: 'Write a letter to a new resident.' })
  await click('生成题目')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'prompt',
    mode: 'essay',
    topic: '大学生活',
  })
  expect(screen.getByLabelText('题目或原文')).toHaveValue('Write a letter to a new resident.')
  expect(screen.queryByText(entry.phrase)).toBeNull()
  expect(api.act).toHaveBeenCalledTimes(1)
})

it('keeps the draft on failed save and can save a revision without requesting feedback', async () => {
  await open()
  await click('写作与翻译')
  change('正文', sentence)
  api.act.mockRejectedValueOnce(new Error('保存失败'))
  await click('保存版本')
  expect(screen.getByText('保存失败')).toBeInTheDocument()
  expect(screen.getByLabelText('正文')).toHaveValue(sentence)
  api.act.mockResolvedValueOnce({
    ...shelf,
    writings: [{ id: 'v', topic: '', text: sentence, feedback: '', created_at: 110 }],
  })
  await click('保存版本')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'save',
    text: sentence,
    topic: '',
  })
  expect(screen.getByText('已保存版本')).toBeInTheDocument()
  expect(screen.getByLabelText('正文')).toHaveValue(sentence)
})

it('lets the learner fetch a known paper without sending a search request', async () => {
  await open()
  await click('找文章或导入')
  expect(api.englishRequest).not.toHaveBeenCalled()
  api.englishRequest.mockResolvedValueOnce({
    title: 'PDF file',
    text: sentence,
    url: 'https://cdn.xschu.com/paper.pdf',
    proof_id: 'p1',
    paper: '2025北京海淀一模',
    note: '',
  })
  fireEvent.click(screen.getByText('2025 北京海淀高三一模英语'))
  expect(await screen.findByLabelText('文章标题')).toHaveValue('2025 北京海淀高三一模英语')
  expect(api.englishRequest).toHaveBeenCalledWith(
    '/english/fetch',
    expect.objectContaining({ scope: 'beijing' })
  )
  expect(api.act).not.toHaveBeenCalled()
})

it('only imports a source after the learner approves the proofread version', async () => {
  await open()
  await click('找文章或导入')
  const url = 'https://example.org/2025'
  api.englishRequest.mockResolvedValueOnce([{ url, title: '试题', snippet: '2025' }])
  await click('搜索')
  expect(api.englishRequest).toHaveBeenLastCalledWith('/english/search', {
    scope: 'beijing',
    query: '',
  })
  const text = sentence.replace('river', 'ri ver')
  api.englishRequest.mockResolvedValueOnce({
    title: article.title,
    text,
    url,
    note: '',
    paper: '',
    proof_id: 'p1',
  })
  await click('提取正文')
  api.englishRequest.mockResolvedValueOnce({
    excerpt: text,
    corrected: sentence,
    note: '断词',
    proof_id: 'p2',
    edits: [{ before: 'ri ver', after: 'river', reason: '多余空格' }],
  })
  await click('提取并校对')
  expect(screen.getByLabelText('文章正文')).toHaveValue(text)
  expect(api.act).not.toHaveBeenCalled()
  await click('采用校订稿')
  expect(screen.getByLabelText('文章正文')).toHaveValue(sentence)
  api.act.mockResolvedValueOnce({ ...shelf, reading })
  await click('保存当前正文并阅读')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'import',
    proof_id: 'p2',
    title: article.title,
    text: sentence,
    url,
  })
  expect(screen.getByText(sentence)).toBeInTheDocument()
})

it('changes the companion for this English course only', async () => {
  await open()
  await click('英语学习设置')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '@dito' } })
  api.act.mockResolvedValueOnce({ ...shelf, course: { ...shelf.course, companion: '@dito' } })
  await click('保存设置')
  expect(api.act).toHaveBeenCalledWith(shelf.course, expect.objectContaining({ action: 'edit', companion: '@dito' }))
})

it('opens a generated reading directly and takes a new title and interests in settings', async () => {
  await open()
  await click('生成新文章')
  change('文章主题', 'water')
  api.act.mockResolvedValueOnce({ ...shelf, reading })
  await click('开始创作')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, { action: 'generate', topic: 'water' })
  expect(screen.getByText(sentence)).toBeInTheDocument()
  await click('英语学习设置')
  change('名称', '读写提升')
  change('感兴趣的话题和备考方向', '水利')
  api.act.mockResolvedValueOnce({
    ...shelf,
    course: { ...shelf.course, title: '读写提升', interests: '水利' },
  })
  await click('保存设置')
  expect(api.act).toHaveBeenLastCalledWith(shelf.course, {
    action: 'edit',
    title: '读写提升',
    interests: '水利',
    llm_selection: null,
  })
  expect(screen.getByText('读写提升')).toBeInTheDocument()
})

it('retries a failed load and makes an archived course read-only', async () => {
  api.loadShelf
    .mockRejectedValueOnce(new Error('连接失败'))
    .mockResolvedValueOnce({ ...shelf, course: { ...shelf.course, archived: true } })
  render(<EnglishWorkspace courseId="english" />)
  expect(await screen.findByText('连接失败')).toBeInTheDocument()
  await click('重新加载')
  expect(screen.queryByRole('button', { name: '找文章或导入' })).toBeNull()
  await click(/开始阅读/)
  select('rely on')
  expect(screen.queryByRole('button', { name: '查阅' })).toBeNull()
  await click('回看重逢')
  expect(screen.queryByText('还陌生')).toBeNull()
  await click('写作与翻译')
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(api.act).not.toHaveBeenCalled()
})
