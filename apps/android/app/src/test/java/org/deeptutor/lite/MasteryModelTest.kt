package org.deeptutor.lite

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class MasteryModelTest {
    @get:Rule val folder = TemporaryFolder()

    private val start = 1_700_000_000_000L
    private val item = StudyPoint("方向导数", "先修", StudyType.PROCEDURE, 3)
    private fun quiz() = StudyQuestion("哪个向量垂直于曲面？", listOf("法向量", "切向量"), "A", "由定义得出。")
    private fun numeric() = StudyQuestion("求 1+1", emptyList(), "2", "相加可得。")

    private fun StudyPoint.attempt(score: Double, now: Long = start): StudyPoint {
        val q = numeric()
        return present(q).grade(q.id, if (score == 1.0) "2" else "3", score, now)
    }

    @Test fun recencyAndEvidenceCaps() {
        assertEquals(0.0, StudyMath.mastery(emptyList(), 5), 0.0)
        assertEquals(1.0, StudyMath.mastery(listOf(0.0, 1.0), 1), 0.0)
        assertEquals("0.333", StudyMath.format(item.attempt(1.0).progress.score))
        assertEquals("0.667", StudyMath.format(item.attempt(1.0).attempt(1.0).progress.score))
        assertEquals("1.0", StudyMath.format(item.attempt(1.0).attempt(1.0).attempt(1.0).progress.score))
        val fourCorrect = listOf(1.0, 1.0, 1.0, 1.0)
        assertEquals(0.875, StudyMath.mastery(listOf(0.0) + fourCorrect, 5), 1e-8)
        assertEquals(0.9375, StudyMath.mastery(listOf(0.5) + fourCorrect, 5), 1e-8)
        assertEquals(1.0, StudyMath.mastery(listOf(0.0, 1.0) + fourCorrect, 5), 1e-8)
    }

    @Test fun deadlineMatchesDesktopReferenceSequence() {
        // Reference dates from SpacedRepetitionScheduler.schedule_review, default strategy.
        val dates = mapOf(
            StudyType.MEMORY to listOf(
                1700009975230L, 1700009975230L, 1700009975230L, 1700128539450L,
                1700440640000L, 1700440640000L, 1700881256597L, 1701672362507L
            ),
            StudyType.PROCEDURE to listOf(
                1700540691200L, 1700540691200L, 1700540691200L, 1701422868524L,
                1700609423414L, 1700609423414L, 1701218846827L, 1702534039379L
            )
        )
        val elapsed = listOf(0, 20, 40, 86400, 432000, 432060, 864000, 1555200)
        val qualities = listOf(1.0, 1.0, 1.0, 1.0, 0.0, 1.0, 0.5, 1.0)
        for ((type, expected) in dates) {
            var point = item.copy(type = type, capacity = 1)
            expected.forEachIndexed { i, due ->
                point = point.attempt(qualities[i], start + elapsed[i] * 1000L)
                assertEquals(due, point.progress.next!!)
                assertTrue(point.progress.passed)
            }
        }
    }

    @Test fun autonomousConfirmationOnlyAddsMissingResponsesAndUndoKeepsRealReview() {
        val partial = item.attempt(1.0).attempt(1.0)
        val confirmed = partial.confirm(start)
        assertEquals(1, confirmed.lines.last().simulated)
        assertEquals(2, confirmed.progress.attempts)
        assertTrue(confirmed.progress.passed)
        assertEquals(partial.attempt(1.0).progress.next, confirmed.progress.next)
        assertSame(confirmed, confirmed.confirm(start + 999))
        assertEquals(partial.progress, confirmed.undoConfirmation().progress)
        val reviewTime = start + 10L * 86400000
        val reviewed = confirmed.attempt(0.0, reviewTime)
        assertTrue(reviewed.progress.passed)
        assertTrue(reviewed.waiting)
        assertEquals(partial.attempt(0.0, reviewTime).progress, reviewed.undoConfirmation().progress)
        val original = item.confirm(start).undoConfirmation()
        assertNull(original.progress.next)
        assertEquals(0, original.progress.attempts)
    }

    @Test fun confirmationClosesUnansweredWithoutCountingIt() {
        val q = quiz()
        val result = item.present(q).confirm(start)
        assertNull(result.pending)
        assertEquals(0, result.progress.attempts)
        assertTrue(result.lines.first().skipped)
        assertEquals(3, result.lines.last().simulated)
        assertTrue(result.progress.next!! > start)
        assertSame(result, result.grade(q.id, "A", 1.0, start))
    }

    @Test fun wrongAnswerWaitsAndRejectsStaleResponses() {
        val q = quiz()
        val p = item.present(q)
        val graded = p.grade(q.id, "B", 0.0, start)
        assertNull(graded.pending)
        assertTrue(graded.waiting)
        assertEquals(1, graded.progress.attempts)
        assertNull(graded.progress.next)
        assertSame(graded, graded.grade(q.id, "A", 1.0, start))
        val next = graded.present(quiz())
        assertFalse(next.waiting)
        assertSame(next, next.grade(q.id, "A", 1.0, start))
        assertTrue(runCatching { p.present(quiz()) }.isFailure)
        assertTrue(runCatching { p.grade(q.id, "B", 1.0, start) }.isFailure)
    }

    @Test fun changingQuestionCountPreservesPastGradeAndPending() {
        val q = quiz()
        val old = item.attempt(1.0).present(q)
        val lower = old.copy(capacity = 2)
        assertEquals(old.progress, lower.progress)
        assertEquals(q, lower.pending)
        val result = lower.grade(q.id, "A", 1.0, start)
        assertTrue(result.progress.passed)
        assertTrue(result.copy(capacity = 5).progress.passed)
        assertFalse(result.copy(capacity = 5).attempt(0.0).progress.score >= 0.9)
        assertTrue(result.copy(capacity = 5).attempt(0.0).progress.passed)
    }

    @Test fun archiveStopsReviewAndBlocksEditingWithoutDroppingPending() {
        val p = item.confirm(start).present(quiz())
        val c = MasteryCourse("几何", "", "", listOf(p), confirmed = true)
        val later = start + 30L * 86400000
        assertEquals(listOf(p), c.due(later))
        val archived = c.copy(archived = true)
        assertTrue(archived.due(later).isEmpty())
        assertTrue(runCatching { archived.withPoint(item) }.isFailure)
        val restored = MasteryJson.decode(MasteryJson.encode(archived)).copy(archived = false)
        assertEquals(c, restored)
        assertEquals(p.pending, restored.due(later).single().pending)
    }

    @Test fun discussionDoesNotConsumeQuestionAndFileSurvivesReload() {
        val q = quiz()
        val question = item.present(q, listOf(PageLink("课本", 181)))
        val p = question.copy(lines = question.lines + StudyLine("提问", learner = true) + StudyLine("进一步讨论"))
        val c = MasteryCourse("几何", "入门", "book", listOf(p), confirmed = true, current = p.id, useImage = false)
        val store = MasteryStore(folder.root)
        store.save(c)
        val reloaded = store.load { fail(it) }.single()
        assertEquals(c, reloaded)
        val after = reloaded.points.first()
        assertEquals(q, after.pending)
        assertEquals(0, after.progress.attempts)
        val graded = c.withPoint(after.grade(q.id, "B", 0.0, start))
        store.save(graded)
        File(folder.root, "broken.json").writeText("{")
        File(folder.root, "incomplete.tmp").writeText("{")
        var errors = 0
        assertEquals(graded, store.load { errors++ }.single())
        assertEquals(1, errors)
        assertTrue(File(folder.root, "broken.json").exists())
    }

    @Test fun structuredResponseValidation() {
        val raw = """{"task":"concept","format":"choice","prompt":"题干","options":["甲","乙"],"key":"b","explanation":"说明"}"""
        assertEquals("B", TutorOutput.question("$raw\n").key)
        assertTrue(runCatching { TutorOutput.question(raw.replace("choice", "short")) }.isFailure)
        assertTrue(runCatching { TutorOutput.question(raw.replace("乙", "甲")) }.isFailure)
        assertTrue(runCatching { TutorOutput.question(raw.replace("b", "z")) }.isFailure)
        val calc = """{"task":"calculation","format":"short","prompt":"求值","key":"2","explanation":"相加"}"""
        assertTrue(TutorOutput.question(calc).options.isEmpty())
        assertTrue(runCatching { TutorOutput.question(calc.replace("calculation", "concept")) }.isFailure)
        assertEquals(0.5, TutorOutput.verdict("""{"result":"partial"}"""), 0.0)
        assertTrue(runCatching { TutorOutput.verdict("""{"result":"uncertain"}""") }.isFailure)
    }

    @Test fun draftsOnlyAllowSupportedTypesAndCapacity() {
        val raw = """{"points":[{"module":"甲","name":"乙","type":"memory","capacity":2}]}"""
        assertEquals(2, TutorOutput.outline(raw).single().capacity)
        assertEquals(3, TutorOutput.outline("""{"points":[{"name":"入门"}]}""").single().capacity)
        assertTrue(runCatching { TutorOutput.outline(raw.replace("memory", "design")) }.isFailure)
        assertTrue(runCatching { TutorOutput.outline(raw.replace("2", "6")) }.isFailure)
        assertTrue(runCatching { TutorOutput.outline(raw.replace("2", "2.1")) }.isFailure)
    }
}
