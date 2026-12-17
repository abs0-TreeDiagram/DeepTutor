package org.deeptutor.lite

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CoursePlanningTest {
    @get:Rule val folder = TemporaryFolder()
    private val store get() = MasteryStore(folder.root)
    private val calls = mutableListOf<Pair<String, String>>()
    private var next = ""
    private val tutor = MasteryTutor({ system, user, image ->
        calls.add(system to user)
        assertNull(image)
        if (next == "hold") awaitCancellation()
        if (next == "[[REVIEW:2:TEACH]]" && system.contains("学习者已选择讲解")) return@MasteryTutor "先看切平面的法向量。"
        next
    }, { _, query, _ ->
        if (query.isEmpty()) listOf(Passage("曲面论", 2, "教材前言"))
        else listOf(Passage("曲面论", 13, "法向量与切平面"))
    }, { _, _ -> error("不要读取原图") }, { "已学多元微积分" })
    private fun session(scope: CoroutineScope) = MasterySession(object : MasteryHost {
        override val scope = scope
        override val books = listOf(Book("pdf", "曲面论", 80))
        override fun notifyReady(text: String) = Unit
        override fun openPage(id: String, page: Int) = Unit
    }, store, tutor)

    private suspend fun MasterySession.finish() {
        withTimeout(6_000) { while (busy) delay(2) }
    }

    private val question = """{"message":"你希望学到什么程度？","choices":["理解几何直觉","能独立计算"]}"""
    private val outline = """{"message":"先看切平面，再学习法向量。","brief":"已学微积分，以计算为主。","points":[
        {"name":"切平面","module":"几何","type":"procedure","capacity":2},
        {"name":"法向量","module":"几何","type":"procedure","capacity":3}]}"""
    private val change = """{"message":"已调整顺序。","points":[{"ref":2},{"ref":1,"capacity":4}]}"""
    private val card = StudyQuestion("选出正确选项", listOf("甲","乙"), "B", "原解析")
    private val a = StudyPoint("切平面", "几何", StudyType.PROCEDURE, 2)
    private val b = StudyPoint("法向量", "几何", StudyType.PROCEDURE, 3)

    @Test fun intakeSurvivesRestartAndCanBeDiscussedBeforeOrAfterDrafting() = runBlocking {
        val s = session(this)
        s.finish()
        s.begin()
        s.title = "微分几何"
        s.selectedBookIds = listOf("pdf")
        s.goal = "两周复习"
        next = question
        s.create(false)
        s.finish()
        val draft = s.course!!
        assertFalse(draft.confirmed)
        assertTrue(draft.points.isEmpty())
        assertEquals(listOf("理解几何直觉", "能独立计算"), draft.planning.single().choices)
        assertEquals(listOf(2,13), draft.planning.single().sources.map { it.page })
        assertTrue(calls.single().first.contains("只补问会改变大纲"))
        assertTrue(calls.single().second.contains("教材前言"))
        s.acceptPlan()
        s.finish()
        assertFalse(s.course!!.confirmed)
        val t = session(this)
        t.finish()
        assertEquals(draft, t.courses.single())
        t.open(draft)
        t.planInput = "能独立计算，时间就按前面说的。"
        next = outline
        t.discuss()
        t.finish()
        assertEquals(2, calls.size)
        assertTrue(calls.last().second.contains("两周复习"))
        assertTrue(calls.last().second.contains("你希望学到什么程度"))
        assertTrue(calls.last().second.contains("能独立计算，时间"))
        val points = t.course!!.points
        assertEquals(2, points.size)
        assertTrue(t.planInput.isEmpty())
        t.planInput = "先学习法向量可以吗？"
        next = """{"message":"可以，需要补一点预备知识。"}"""
        t.discuss()
        t.finish()
        assertEquals(points, t.course!!.points)
        assertTrue(calls.last().second.contains("切平面"))
        next = change
        t.planInput = "调整顺序，把切平面改成四题。"
        t.discuss()
        t.finish()
        assertEquals(points.reversed().map { it.id }, t.course!!.points.map { it.id })
        assertEquals(4, t.course!!.points.last().capacity)
        assertFalse(t.course!!.confirmed)
        assertEquals(7, t.course!!.planning.size)
        t.acceptPlan()
        t.finish()
        assertEquals(4, calls.size)
        assertTrue(t.course!!.confirmed)
        assertNull(t.point)
        t.edit(t.course!!.copy(useImage = false))
        t.finish()
        t.study(t.course!!.points.first())
        t.finish()
        assertEquals(4, calls.size)
        next = "这节课的目标是求法向量。"
        t.send(StudyAction.TEACH)
        t.finish()
        assertTrue(calls.last().second.contains("已学微积分，以计算为主"))
        assertFalse(calls.last().second.contains("先学习法向量可以吗"))
        assertTrue(calls.last().first.contains("先讲背景和核心直觉"))
        assertEquals(0, t.point!!.progress.attempts)
    }

    @Test fun sendingImmediatelyFreesBothInputsAndProtectsTheNextDraft() = runBlocking {
        store.save(MasteryCourse("几何", "", "", listOf(a,b), confirmed = true))
        val s = session(this)
        s.finish()
        s.open(s.courses.single())
        s.study(a)
        s.finish()
        next = "hold"
        s.ask = "第一问"
        s.send(StudyAction.ASK)
        assertEquals("", s.ask)
        assertEquals("第一问", s.pendingText)
        withTimeout(5000) { while (calls.isEmpty()) delay(2) }
        s.cancel()
        s.finish()
        assertEquals("第一问", s.ask)
        assertNull(s.pendingText)
        assertTrue(s.point!!.lines.isEmpty())

        next = "第一问的回复"
        s.send(StudyAction.ASK)
        assertEquals("", s.ask)
        s.ask = "第一问"
        s.send(StudyAction.ASK)
        s.finish()
        assertEquals("第一问", s.ask)
        assertEquals(listOf("第一问","第一问的回复"), s.point!!.lines.map { it.text })
        assertNull(s.pendingText)
        s.startPlanning()
        next = "hold"
        s.planInput = "调换顺序"
        s.discuss()
        assertEquals("", s.planInput)
        assertEquals("调换顺序", s.pendingText)
        s.planInput = "下一问"
        withTimeout(5000) { while (calls.size < 3) delay(2) }
        s.cancel()
        s.finish()
        assertEquals("下一问", s.planInput)
        assertTrue(s.error.contains("调换顺序"))
        assertNull(s.pendingText)
        next = change
        s.discuss()
        s.planInput = "下一问"
        s.finish()
        assertEquals("", s.error)
        assertEquals("下一问", s.planInput)
    }

    @Test fun emptyCourseRetrySkipAndBadResponsesCannotOverwriteDraft() = runBlocking {
        val s = session(this)
        s.finish()
        s.begin()
        s.title = "几何"
        next = "hold"
        s.create(false)
        withTimeout(5_000) { while (calls.isEmpty()) delay(2) }
        s.cancel()
        s.finish()
        assertTrue(s.course!!.points.isEmpty())
        assertEquals(s.course, store.load { fail(it) }.single())
        s.planInput = "仅学曲面。"
        next = question
        s.discuss(direct = true)
        s.finish()
        assertTrue(s.error.isNotEmpty())
        assertTrue(s.course!!.planning.isEmpty())
        assertEquals("仅学曲面。", s.planInput)
        next = outline
        s.discuss(direct = true)
        s.finish()
        assertTrue(calls.last().first.contains("不再提问"))
        val before = s.course!!
        next = """{"message":"无效方案","points":[{"ref":100}]}"""
        s.planInput = "保留第二点。"
        s.discuss()
        s.finish()
        assertEquals(before, s.course)
        assertEquals("保留第二点。", s.planInput)
    }

    @Test fun revisionIsSeparateFromLiveCourseAndReplaysLatestProgress() = runBlocking {
        val pending = a.present(card)
        val done = b.confirm(12000)
        val original = MasteryCourse("几何", "", "", listOf(pending, done), confirmed=true, current=a.id)
        store.save(original)
        val s = session(this)
        s.finish()
        s.open(s.courses.single())
        s.study(pending)
        s.startPlanning()
        s.planInput = "切平面放在后面。"
        next = change
        s.discuss()
        s.finish()
        val proposed = s.course!!
        assertEquals(original.points, proposed.points)
        assertEquals(4, proposed.workingPoints().last().capacity)
        assertTrue(proposed.changeSummary().any { it.contains("4 题") })
        assertEquals(proposed, store.load { fail(it) }.single())
        s.send(StudyAction.QUIZ)
        s.study(pending)
        assertNull(s.point)
        assertEquals(1, calls.size)
        s.back()
        assertEquals(card, s.point!!.pending)
        s.submit(card.id, "A")
        s.finish()
        assertTrue(s.point!!.waiting)
        s.startPlanning()
        s.acceptPlan()
        s.finish()
        assertEquals(a.id, s.pointId)
        assertTrue(s.point!!.waiting)
        assertEquals(1, s.point!!.progress.attempts)
        assertNull(s.point!!.pending)
        assertNull(s.course!!.revision)
        assertEquals(4, s.point!!.capacity)
        assertEquals(done, s.course!!.points.first())
        s.startPlanning()
        s.planInput = "撤回这个顺序"
        s.discuss()
        s.finish()
        assertNotNull(s.course!!.revision)
        s.discardPlan()
        s.finish()
        assertNull(s.course!!.revision)
        assertEquals(done, s.course!!.points.first())
    }

    @Test fun staleRemovalsAndRewritesAreRejectedAfterStartingAPoint() {
        val course = MasteryCourse("几何", "", "", listOf(a,b), confirmed = true)
        val preview = course.planReply("""{"message":"建议移除","points":[{"ref":2}]}""", "删掉第一点", false, emptyList())
        val active = preview.withPoint(a.present(card))
        assertThrows(IllegalArgumentException::class.java) { active.acceptOutline() }
        assertEquals(card, active.points.first().pending)
        assertThrows(IllegalArgumentException::class.java) {
            active.copy(revision = null).planReply("""{"points":[{"ref":1,"name":"冒名"},{"ref":2}]}""", "", false, emptyList())
        }
    }

    @Test fun oldCourseCanEnterPlanningFromDiscussionWithoutMutatingPendingQuestion() = runBlocking {
        val original = MasteryCourse("几何", "", "", listOf(a.present(card),b), confirmed = true)
        val old = JSONObject(MasteryJson.encode(original))
        listOf("brief", "planning", "revision").forEach { old.remove(it) }
        val first = old.getJSONArray("points").getJSONObject(0)
        first.remove("deferred")
        first.getJSONArray("lines").getJSONObject(0).remove("voided")
        assertEquals(original, MasteryJson.decode(old.toString()))
        store.save(original)
        val s = session(this)
        s.finish()
        s.open(s.courses.single())
        s.study(s.course!!.points.first())
        s.finish()
        s.ask = "我想调整大纲"
        next = "[[OUTLINE]]"
        s.send(StudyAction.ASK)
        s.finish()
        assertTrue(s.revising)
        assertEquals("我想调整大纲", s.planInput)
        assertEquals(card, s.course!!.points.first().pending)
        next = change
        s.discuss()
        s.finish()
        s.acceptPlan()
        s.finish()
        assertEquals(card, s.point!!.pending)
        assertEquals(0, s.point!!.progress.attempts)
    }

    @Test fun askingForAChangeOfModeResumesPendingCardsAndProtectsDrafts() = runBlocking {
        val done = b.confirm(0)
        val original = MasteryCourse("几何", "", "", listOf(a.present(card), done), confirmed = true)
        store.save(original)
        val s = session(this)
        s.finish()
        s.open(s.courses.single())
        s.study(original.points.first())
        s.finish()
        s.answers[card.id] = "A"
        s.ask = "我想复习法向量，先讲一下。"
        next = "[[REVIEW:2:TEACH]]"
        s.send(StudyAction.ASK)
        s.finish()
        assertTrue(s.reviewing)
        assertEquals(b.id, s.pointId)
        assertEquals("先看切平面的法向量。", s.point!!.lines.last().text)
        assertTrue(calls.last().first.contains("复习只考"))
        assertTrue(calls.last().first.contains("学习者已选择讲解"))
        assertEquals(2, calls.size)
        s.ask = "回去做切平面的题"
        next = "[[STUDY:1:QUIZ]]"
        s.send(StudyAction.ASK)
        s.finish()
        assertEquals(3, calls.size)
        assertFalse(s.reviewing)
        assertEquals(card, s.point!!.pending)
        assertEquals("A", s.answers[card.id])
        s.ask = "我要复习"
        next = "[[REVIEW:1]]"
        s.send(StudyAction.ASK)
        s.finish()
        assertTrue(s.error.isNotEmpty())
        assertEquals(a.id, s.pointId)
        assertEquals(card, s.point!!.pending)
        s.skip(card.id)
        s.finish()
        assertNull(s.point!!.pending)
        assertFalse(s.answers.containsKey(card.id))
        assertEquals(0, s.point!!.progress.attempts)
    }

    @Test fun passingAndFollowingUpDoesNotSwitchModeUntilTheLearnerChooses() = runBlocking {
        val first = a.copy(capacity = 1).present(card)
        store.save(MasteryCourse("几何", "", "", listOf(first, b), confirmed = true))
        val s = session(this)
        s.finish()
        s.open(s.courses.single())
        s.study(first)
        s.finish()
        s.submit(card.id, "B")
        s.finish()
        assertTrue(s.point!!.progress.passed)
        assertTrue(calls.isEmpty())
        s.ask = "这个结论有例外吗？"
        next = "这里假设曲面正则。"
        s.send(StudyAction.ASK)
        s.finish()
        assertTrue(calls.single().first.startsWith(DesktopMastery.study))
        assertFalse(s.reviewing)
        next = "先从切平面说起。"
        s.startNext(b, StudyAction.TEACH)
        s.finish()
        assertEquals(b.id, s.pointId)
        assertEquals(next, s.point!!.lines.last().text)
        assertEquals(2, calls.size)
        assertEquals(b.id, store.load { fail(it) }.single().current)
    }

    @Test fun emptyPointListIsOnlyAcceptedForDiscussion() {
        val c = MasteryCourse("几何", "", "", listOf(a, b))
        val raw = """{"message":"还想讨论课程目标吗？","points":[]}"""
        assertEquals(c.points, c.planReply(raw, "", false, emptyList()).points)
        assertThrows(IllegalArgumentException::class.java) { c.planReply(raw, "", true, emptyList()) }
    }

    @Test fun helperForReviewDoesNotUseTheNewLessonPrompt() = runBlocking {
        val c = MasteryCourse("几何", "", "", listOf(a.confirm(0)), confirmed = true)
        next = "可以从投影理解。"
        tutor.generate(c,c.points.first(),StudyAction.ASK,"如何理解",null)
        assertTrue(calls.single().first.contains("复习只考"))
        assertTrue(calls.single().first.contains("不要顺势开始教新的知识点"))
    }
}
