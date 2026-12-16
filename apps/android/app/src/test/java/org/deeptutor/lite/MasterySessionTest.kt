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
        s.edit(s.course!!.copy(confirmed = true))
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
