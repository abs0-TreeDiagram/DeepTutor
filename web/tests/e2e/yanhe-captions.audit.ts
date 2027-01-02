import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { sourceModuleInventory } from './fixtures/modules'
import { emptyLearningIndex } from './fixtures/learning-index'
import { emptyTaskBoard } from './fixtures/task-board'

// A silent, solid-color clip. Recreate with ffmpeg -f lavfi -i
// color=c=teal:s=160x90:r=1:d=24 -c:v libvpx -an yanhe-layout.webm
const clip = readFileSync(join(__dirname, 'fixtures/yanhe-layout.webm'))
const captions = ['单句', '能量法'.repeat(28), '较长的课堂字幕'.repeat(80), '再次回到单句']
const cues = captions.map((text, i) => ({ text, start: i * 5 + 1, end: i * 5 + 5 }))
const lecture = {
  id: 'layout',
  title: '合成课次',
  date: '',
  position: 0,
  duration: 24,
  lines: cues.length,
  topics: 0,
  media: { screen: { managed: true, size: clip.length } },
}
const fixtures: Record<string, unknown> = {
  '/api/modules': sourceModuleInventory,
  '/api/dashboard/learning-index': emptyLearningIndex,
  '/api/task-board': emptyTaskBoard,
  '/api/auth/status': { enabled: false, authenticated: true },
  '/api/settings': { catalog: {} },
  '/api/partners': [],
  '/api/partner-groups': [],
  '/api/yanhe': [
    { id: 'course', title: '合成课程', lectures: [lecture], materials: [], bookmarks: [] },
  ],
  '/api/yanhe/lectures/layout': {
    ...lecture,
    cues,
    chapters: [],
    turns: [],
    warnings: [],
    bookmarks: [],
  },
}

test('Yanhe captions keep video, controls and player fixed in page and fullscreen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 930 })
  await page.routeWebSocket('**/ws**', () => {})
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path !== '/api/yanhe/lectures/layout/video/screen') {
      return route.fulfill({ json: fixtures[path] ?? {} })
    }
    const start = Number(
      route
        .request()
        .headers()
        .range?.match(/bytes=(\d+)-/)?.[1] ?? 0
    )
    return route.fulfill({
      status: 206,
      contentType: 'video/webm',
      body: clip.subarray(start),
      headers: {
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${clip.length - 1}/${clip.length}`,
      },
    })
  })
  await page.goto('/learning/yanhe')
  await page.getByText('合成课程', { exact: true }).click()
  await page
    .getByRole('button', { name: /合成课次/ })
    .first()
    .click()
  const video = page.getByLabel('屏幕录像', { exact: true })
  const caption = page.getByLabel('当前字幕')
  const seek = page.getByLabel('播放位置')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0)
  await page.evaluate(() => document.fonts.ready)

  for (const fullscreen of [false, true]) {
    if (fullscreen) {
      await page.getByRole('button', { name: '全屏', exact: true }).click()
      await page.waitForFunction(() => document.fullscreenElement)
    }
    let baseline
    for (const [i, text] of ['', ...captions].entries()) {
      await seek.fill(String(i ? cues[i - 1].start + 1 : 0))
      await expect(caption).toHaveText(text)
      const boxes = await caption.evaluate(el => {
        const player = el.parentElement!
        const rect = (node: Element) => {
          const { x, y, width, height } = node.getBoundingClientRect()
          return { x, y, width, height }
        }
        return {
          fullscreen: document.fullscreenElement === player,
          player: rect(player),
          video: rect(player.querySelector('video')!),
          caption: rect(el),
          controls: rect(el.nextElementSibling!),
        }
      })
      expect(boxes.fullscreen).toBe(fullscreen)
      baseline ??= boxes
      expect(boxes, `caption ${i}, fullscreen=${fullscreen}`).toEqual(baseline)
      if (i === 3) {
        const bottom = await caption.locator('span').evaluate(node => {
          node.scrollTop = node.scrollHeight
          return node.scrollTop
        })
        expect(bottom).toBeGreaterThan(0)
      }
    }
  }
})
