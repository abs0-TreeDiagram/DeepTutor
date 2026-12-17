package org.deeptutor.lite

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class MasteryTutorTest {
    private val point = StudyPoint("曲面法向量", "几何", StudyType.MEMORY, 1)
    private val course = MasteryCourse("几何", "补充先修", "教材一", listOf(point), confirmed = true)
    private val draft = """{"points":[{"name":"曲面法向量","module":"几何","capacity":1}]}"""
    private val quiz = """{"task":"concept","format":"choice","prompt":"选法向量","options":["甲","乙"],"key":"A","explanation":"由定义可知。"}"""
    private val page = byteArrayOf(1, 2, 3)

    @Test fun draftUsesPrefaceAndSearchWithoutSendingPages() = runBlocking {
        val tutor = MasteryTutor(
            { _, prompt, image ->
                assertNull(image)
                assertTrue(prompt.contains("教材序言"))
                assertTrue(prompt.contains("相关章节"))
                assertTrue(prompt.contains("中文"))
                draft
            },
            { id, query, _ ->
                assertEquals("教材一", id)
                if (query.isEmpty()) listOf(Passage("几何", 1, "教材序言"))
                else listOf(Passage("几何", 34, "相关章节"))
            },
            { _, _ -> error("大纲阶段不应发送图片") },
            { "中文" }
        )
        val result = tutor.plan(MasteryCourse("几何","入门","教材一", emptyList()), "")
        assertEquals("曲面法向量", result.points.single().name)
    }

    @Test fun questionKeepsPhysicalSourceAndChoiceGradesWithoutNetwork() = runBlocking {
        var calls = 0
        val tutor = MasteryTutor(
            { _, prompt, image ->
                assertSame(page, image)
                assertTrue(prompt.contains("第 181 页"))
                calls++
                quiz
            },
            { _, _, _ -> listOf(Passage("教材", 181, "法向量")) },
            { id, n ->
                assertEquals("教材一", id)
                assertEquals(181, n)
                page
            },
            { "" }
        )
        val q = tutor.generate(course, point, StudyAction.QUIZ, "", null).line
        assertEquals(PageLink("教材", 181, "教材一"), q.sources.single())
        assertEquals(0.0, tutor.grade(q.quiz!!, "B"), 0.0)
        assertEquals(1.0, tutor.grade(q.quiz, "A"), 0.0)
        assertEquals(1, calls)
    }

    @Test fun discussingSketchDoesNotRevealKeyOrGradeAnUnansweredProblem() = runBlocking {
        val q = StudyQuestion("计算", emptyList(), "隐藏答案", "隐藏解析")
        val pending = point.present(q)
        val sketch = byteArrayOf(4, 8)
        val tutor = MasteryTutor(
            { _, prompt, image ->
                assertSame(sketch, image)
                assertFalse(prompt.contains("隐藏答案"))
                assertFalse(prompt.contains("隐藏解析"))
                assertTrue(prompt.contains("草稿"))
                "你可以检查一下第一行。"
            },
            { _, _, _ -> listOf(Passage("教材", 181, "材料")) },
            { _, _ -> error("已有手写草稿，不另附原页") },
            { "" }
        )
        val result = tutor.generate(course, pending, StudyAction.ASK, "这里哪里有问题？", sketch)
        assertFalse(result.askToConfirm)
        assertNull(result.line.quiz)
        assertSame(q, pending.pending)
        assertEquals(0, pending.progress.attempts)
    }

    @Test fun textOnlyRequestsDoNotReadUnboundBooksOrApplyMasteryChanges() = runBlocking {
        val tutor = MasteryTutor(
            { _, _, _ -> "请确认。[[CONFIRM]]" }, { _, _, _ -> error("未绑定教材") },
            { _, _ -> error("未绑定教材") }, { "" }
        )
        val reply = tutor.generate(course.copy(bookId = ""), point, StudyAction.ASK, "标记我已掌握", null)
        assertTrue(reply.askToConfirm)
        assertFalse(point.progress.passed)
        assertEquals("请确认。", reply.line.text)
    }

    @Test fun unansweredQuestionSurvivesLongDiscussionInPromptWithoutItsKey() = runBlocking {
        val q = StudyQuestion("原始待答题", emptyList(), "保密结果", "保密解释")
        val current = point.present(q)
        val long = current.copy(lines = current.lines + List(32) { StudyLine("近".repeat(2000)) })
        val tutor = MasteryTutor(
            { _, prompt, _ ->
                assertTrue(prompt.contains("原始待答题"))
                assertFalse(prompt.contains("保密"))
                assertTrue(prompt.length < 10_000)
                "已保留。"
            },
            { _, _, _ -> error("未绑定教材") }, { _, _ -> error("未绑定教材") }, { "" }
        )
        val reply = tutor.generate(course.copy(bookId = ""), long, StudyAction.ASK, "上面那道题呢？", null)
        assertFalse(reply.askToConfirm)
    }

    @Test fun noSourcesIsDistinctFromStudyingWithoutBook() = runBlocking {
        val tutor = MasteryTutor(
            { _, _, _ -> error("教材不可用，不能假定材料存在") },
            { _, _, _ -> emptyList() }, { _, _ -> error("找不到原页") }, { "" }
        )
        val result = runCatching { tutor.generate(course, point, StudyAction.TEACH, "", null) }
        assertTrue(result.exceptionOrNull() is IllegalArgumentException)
    }

    @Test fun exactCalculationsAreLocalAndEquivalentResultsCanBeReviewed() = runBlocking {
        var calls = 0
        val tutor = MasteryTutor(
            { _, prompt, image ->
                assertNull(image)
                assertTrue(prompt.contains("1/2"))
                assertTrue(prompt.contains("0.5"))
                calls++
                """{"result":"correct"}"""
            },
            { _, _, _ -> error("只批改") }, { _, _ -> error("只批改") }, { "" }
        )
        val q = StudyQuestion("求比值", emptyList(), "1/2", "除法")
        assertEquals(1.0, tutor.grade(q, " 1/2 "), 0.0)
        assertEquals(0, calls)
        assertEquals(1.0, tutor.grade(q, "0.5"), 0.0)
        assertEquals(1, calls)
    }
}
