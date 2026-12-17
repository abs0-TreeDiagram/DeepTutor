package org.deeptutor.lite

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MasterySessionTest {
    @get:Rule val folder = TemporaryFolder()

    private class Host(override val scope: CoroutineScope) : MasteryHost {
        override val books = emptyList<Book>()
        val notices = mutableListOf<String>()
        override fun notifyReady(text: String) { notices += text }
        override fun openPage(id: String, page: Int) = error("本测试未指定教材")
    }

    private val draft = """{"points":[{"name":"正交","module":"向量","capacity":2}]}"""
    private fun choice(question: String) =
        """{"task":"concept","format":"choice","prompt":"$question","options":["甲","乙"],"key":"A","explanation":"说明"}"""

    private class Fixture(scope: CoroutineScope, val store: MasteryStore) {
        var calls = 0
        var next = ""
        var hold = false
        var lastImage: ByteArray? = null
        val host = Host(scope)
        val tutor = MasteryTutor(
            { _, _, image ->
                calls++
                lastImage = image
                if (hold) awaitCancellation()
                next
            },
            { _, _, _ -> error("本测试未指定教材") },
            { _, _ -> error("本测试未指定教材") }, { "" }
        )
        fun load() = MasterySession(host, store, tutor)
    }

    private suspend fun MasterySession.finish() {
        withTimeout(5_000L) { while (busy) delay(1L) }
    }

    private suspend fun StudyNotebook.finishWrite() {
        withTimeout(5_000L) { while (busy) delay(1L) }
        assertEquals("", error)
    }

    @Test fun notebookNeverContactsTutorOrAdvancesCourse() = runBlocking {
        val state = Fixture(this, MasteryStore(folder.root))
        val line = StudyLine("两个分量")
        val p = StudyPoint("向量", "基础", StudyType.MEMORY, 3, lines = listOf(line))
        val c = MasteryCourse("几何", "", "", listOf(p), confirmed = true, current = p.id,
            planning = listOf(PlanMessage("目标")))
        state.store.save(c)
        val s = state.load()
        s.finish()
        s.open(c)
        s.study(p)
        val b = s.notebook
        b.selected(c, p, line.id, org.json.JSONObject().put("quote", line.text))
        b.write(b.passage!!.copy(style = "blue"), fromEditor = false)
        b.finishWrite()
        val n = b.entries.single()
        s.ask = "问题"
        b.quote(n)
        assertEquals("问题\n\n> 两个分量\n\n", s.ask)
        b.write(n.copy(body = "需要再看"))
        b.finishWrite()
        b.show()
        b.attachSketch(byteArrayOf(1, 2, 3))
        assertEquals("AQID", b.draft!!.image)
        b.write(b.draft!!)
        b.finishWrite()
        assertFalse(s.hasSketch)
        val next = state.load()
        next.finish()
        next.jumpToNote(next.notebook.entries.first { it.quote.isNotEmpty() })
        assertEquals(p.id, next.pointId)
        assertEquals("需要再看", next.notebook.focus?.body)
        assertEquals(c, next.course)
        next.startPlanning()
        val book = next.notebook
        book.selected(c, null, "plan-0", org.json.JSONObject().put("quote", "目标"))
        book.write(book.passage!!, fromEditor = false)
        book.finishWrite()
        next.back()
        next.jumpToNote(book.entries.first { it.message == "plan-0" })
        assertTrue(next.revising)
        assertEquals(0, state.calls)
    }

    @Test fun notebookFollowsTheLessonWithoutMovingAnOpenDraftOrManualFilter() = runBlocking {
        val state = Fixture(this, MasteryStore(folder.root))
        val first = StudyPoint("长度", "向量", StudyType.MEMORY, 3)
        val second = first.copy(name = "方向", id = masteryId())
        val c = MasteryCourse("几何", "", "", listOf(first, second), current = first.id, confirmed = true)
        state.store.save(c)
        val s = state.load()
        s.finish()
        s.open(c)
        s.study(first)
        val b = s.notebook
        b.show()
        assertEquals(first.id, b.point)
        s.study(second)
        s.finish()
        assertEquals(second.id, b.point)
        b.edit(b.blank().copy(body = "待补充"))
        s.study(first)
        s.finish()
        assertEquals(second.id, b.draft!!.point)
        b.write(b.draft!!)
        b.finishWrite()
        assertEquals(second.id, b.entries.single().point)
        b.choose(c.id, "")
        s.study(second)
        s.finish()
        assertEquals("", b.point)
    }

    @Test fun discardDraftCourseFromShelfKeepsUnrelatedNotes() = runBlocking {
        val state = Fixture(this, MasteryStore(folder.root))
        val c = MasteryCourse("未完成", "", "", emptyList())
        state.store.save(c)
        val unrelated = StudyNote(title = "独立")
        state.store.notes.save(unrelated)
        state.store.notes.save(StudyNote(course = c.id, title = "大纲"))
        val s = state.load()
        s.finish()
        s.open(c)
        s.planInput = "未发送"
        s.back()
        s.deleteCourse(c.id, true)
        s.finish()
        assertEquals("", s.error)
        assertTrue(s.courses.isEmpty())
        assertEquals(listOf(unrelated), s.notebook.entries)
        assertEquals(0, state.calls)
    }

    @Test fun confirmOutlineWaitForChoicePersistDiscussionAndProtectArchive() = runBlocking {
        val state = Fixture(this, MasteryStore(folder.root))
        val s = state.load()
        s.finish()
        s.begin()
        s.title = "几何"
        state.next = draft
        s.create(false)
        s.finish()
        assertFalse(s.course!!.confirmed)
        assertEquals(1, state.calls)
        s.acceptPlan()
        s.finish()
        s.study(s.course!!.points.single())
        s.finish()
        assertEquals(1, state.calls)
        assertTrue(s.point!!.lines.isEmpty())
        state.next = choice("第一题")
        s.send(StudyAction.QUIZ)
        s.finish()
        val quiz = s.point!!.pending!!
        state.next = "仅讨论定义。"
        s.ask = "请解释定义"
        s.send(StudyAction.ASK)
        s.finish()
        assertEquals(3, state.calls)
        assertEquals(0, s.point!!.progress.attempts)
        assertEquals(quiz, s.point!!.pending)

        val t = state.load()
        t.finish()
        t.open(t.courses.single())
        t.study(t.course!!.points.single())
        t.finish()
        assertEquals(quiz, t.point!!.pending)
        t.submit(quiz.id, "B")
        t.submit(quiz.id, "B")
        t.finish()
        assertEquals(3, state.calls)
        assertTrue(t.point!!.waiting)
        assertEquals(1, t.point!!.progress.attempts)
        t.back()
        t.archive()
        t.finish()
        t.open(t.courses.single())
        t.study(t.course!!.points.single())
        t.send(StudyAction.EXPLAIN)
        t.applyConfirmation()
        t.finish()
        assertTrue(t.course!!.archived)
        assertEquals(3, state.calls)
        assertTrue(t.point!!.waiting)
        assertFalse(t.point!!.progress.passed)
    }

    @Test fun confirmationThroughConversationIsBoundToCurrentPointAndPreservesUnrelatedDrafts() = runBlocking {
        val store = MasteryStore(folder.root)
        val q = StudyQuestion("正交条件", listOf("甲", "乙"), "A", "解析")
        val one = StudyPoint("正交", "向量", StudyType.MEMORY, 2).present(q)
        val two = StudyPoint("基底", "向量", StudyType.PROCEDURE, 1)
        store.save(MasteryCourse("几何", "", "", listOf(one, two), confirmed = true))
        val state = Fixture(this, store)
        val s = state.load()
        s.finish()
        s.open(s.courses.single())
        s.study(one)
        s.finish()
        s.ask = "请将「正交」标记为已掌握"
        s.answers[q.id] = "B"
        s.study(two)
        s.finish()
        assertTrue(s.ask.isEmpty())
        s.applyConfirmation(one.id)
        s.finish()
        assertFalse(s.point!!.progress.passed)
        s.study(one)
        s.finish()
        assertEquals("请将「正交」标记为已掌握", s.ask)
        assertEquals("B", s.answers[q.id])
        state.next = "请确认。\n[[CONFIRM]]"
        s.send(StudyAction.ASK)
        s.finish()
        assertTrue(s.confirming)
        assertFalse(s.point!!.progress.passed)
        assertEquals(q, s.point!!.pending)
        s.applyConfirmation(one.id)
        s.finish()
        assertTrue(s.point!!.progress.passed)
        assertEquals(0, s.point!!.progress.attempts)
        assertNull(s.answers[q.id])
        assertFalse(s.course!!.points.last().progress.passed)
        assertEquals(1, state.calls)
    }

    @Test fun pendingSketchOnlyFollowsItsOwnPoint() = runBlocking {
        val store = MasteryStore(folder.root)
        val a = StudyPoint("曲面", "几何", StudyType.PROCEDURE, 2)
        val b = StudyPoint("切平面", "几何", StudyType.MEMORY, 1)
        store.save(MasteryCourse("几何", "", "", listOf(a, b), confirmed = true))
        val state = Fixture(this, store)
        state.next = "收到提问。"
        val s = state.load()
        s.finish()
        s.open(s.courses.single())
        val image = byteArrayOf(3, 4)
        assertFalse(s.attachSketch(a.id, image))
        s.study(a)
        s.finish()
        assertTrue(s.attachSketch(a.id, image))
        s.study(b)
        s.finish()
        assertFalse(s.hasSketch)
        assertFalse(s.attachSketch(a.id, byteArrayOf(7)))
        s.ask = "切平面如何确定？"
        s.send(StudyAction.ASK)
        s.finish()
        assertEquals(1, state.calls)
        assertNull(state.lastImage)
        s.study(a)
        s.finish()
        assertTrue(s.hasSketch)
        s.send(StudyAction.ASK)
        s.finish()
        assertEquals(2, state.calls)
        assertSame(image, state.lastImage)
        assertFalse(s.hasSketch)
        assertEquals(0, s.point!!.progress.attempts)
    }

    @Test fun failedNextQuestionPreservesGradeAndCancellationLeavesStateUsable() = runBlocking {
        val store = MasteryStore(folder.root)
        val q = StudyQuestion("第一题", listOf("甲", "乙"), "A", "解释")
        val p = StudyPoint("方向", "向量", StudyType.MEMORY, 2).present(q)
        val course = MasteryCourse("几何", "", "", listOf(p), confirmed = true)
        store.save(course)
        val state = Fixture(this, store)
        val s = state.load()
        s.finish()
        s.open(s.courses.single())
        s.study(p)
        s.finish()
        state.next = "invalid"
        s.submit(q.id, "A")
        s.finish()
        assertEquals(1, state.calls)
        assertTrue(s.error.isNotEmpty())
        val saved = store.load { fail(it) }.single().points.single()
        assertEquals(1, saved.progress.attempts)
        assertNull(saved.pending)
        s.submit(q.id, "A")
        assertEquals(1, state.calls)

        state.hold = true
        s.send(StudyAction.QUIZ)
        withTimeout(5000) { while (state.calls < 2) delay(1L) }
        s.cancel()
        s.finish()
        assertEquals(saved, s.point)
        state.hold = false
        state.next = choice("第二题")
        s.send(StudyAction.QUIZ)
        s.finish()
        s.submit(s.point!!.pending!!.id, "A")
        s.finish()
        assertEquals(3, state.calls)
        assertTrue(s.point!!.progress.passed)
        assertEquals(2, s.point!!.progress.attempts)
        assertNull(s.point!!.pending)
    }
}
