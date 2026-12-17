package org.deeptutor.lite

import org.junit.Assert.*
import org.junit.Test

class MasteryCorrectionsTest {
    private val start = 1_700_000_000_000L
    private val day = 86_400_000L
    private val a = StudyPoint("导数", "一元微积分", StudyType.PROCEDURE, 2)
    private val b = StudyPoint("积分", "一元微积分", StudyType.PROCEDURE, 3)
    private val c = StudyPoint("偏导数", "多元微积分", StudyType.PROCEDURE, 1)
    private val q = StudyQuestion("求导数", emptyList(), "2", "对一次函数求导。")

    private fun course(vararg points: StudyPoint) =
        MasteryCourse("微积分", "", "", points.toList(), confirmed = true)

    private fun StudyPoint.attempt(score: Double, time: Long = start, quiz: StudyQuestion = q.copy(id = masteryId())) =
        present(quiz).grade(quiz.id, if (score == 1.0) "2" else "3", score, time)

    @Test fun deferClosesOnlyTheOpenCardAndNeverGrantsCredit() {
        val pending = a.attempt(1.0).present(q)
        val postponed = pending.defer()
        assertTrue(postponed.deferred)
        assertNull(postponed.pending)
        assertTrue(postponed.lines.last().skipped)
        assertSame(q, postponed.lines.last().quiz)
        assertEquals(pending.progress, postponed.progress)
        assertSame(postponed, postponed.grade(q.id, "2", 1.0, start))
        assertFalse(postponed.present(q.copy(id = masteryId())).deferred)
        val confirmed = postponed.confirm(start)
        assertFalse(confirmed.deferred)
        val review = confirmed.present(q.copy(id = masteryId()))
        assertSame(review, review.defer())
    }

    @Test fun nextStudyResumesPendingThenCurrentAndLeavesDeferredUntilLast() {
        val current = course(a, b, c).copy(current = b.id)
        assertEquals(b, current.nextStudy())
        val pending = c.present(q)
        assertEquals(pending, current.withPoint(pending).nextStudy())
        val reviewing = c.confirm(start).present(q)
        assertEquals(b, current.withPoint(reviewing).nextStudy())
        assertEquals(reviewing, current.withPoint(reviewing).reviews(start).single())
        val postponed = current.withPoint(b.defer())
        assertEquals(a, postponed.nextStudy())
        assertEquals(c, postponed.following(a.id))
        assertEquals(a, postponed.following(c.id))
        val remaining = postponed.withPoint(a.confirm(start)).withPoint(c.confirm(start))
        assertEquals(b.defer(), remaining.nextStudy())
        assertEquals(b.defer(), remaining.following(a.id))
        assertNull(remaining.following(b.id))
        assertNull(remaining.withPoint(b.confirm(start)).nextStudy())
        assertNull(current.copy(confirmed = false).nextStudy())
        assertNull(current.copy(archived = true).nextStudy())
    }

    @Test fun reviewsPrioritizeDuePointsAndAllowEarlyReview() {
        val early = a.confirm(start)
        val later = b.confirm(start + 10 * day)
        val tomorrow = c.confirm(start + day)
        val active = course(later, tomorrow, early)
        val now = tomorrow.progress.next!!
        assertEquals(listOf(early, tomorrow), active.due(now))
        assertEquals(listOf(early, tomorrow, later), active.reviews(now))
        assertEquals(listOf(early, tomorrow), active.withPoint(b).reviews(now))
        assertTrue(active.copy(archived = true).reviews(now).isEmpty())
        assertTrue(active.copy(confirmed = false).reviews(now).isEmpty())
    }

    @Test fun voidPendingRetainsItsSourceAndRejectsLateAnswer() {
        val open = a.present(q, listOf(PageLink("教材", 24)))
        val revised = open.voidQuestion(q.id)
        assertNull(revised.pending)
        assertEquals(open.lines.single().copy(voided = true), revised.lines.single())
        assertFalse(revised.waiting)
        assertEquals(a.progress, revised.progress)
        assertSame(revised, revised.grade(q.id, "2", 1.0, start))
        assertSame(revised, revised.voidQuestion(q.id))
        assertSame(revised, revised.voidQuestion("other"))
    }

    @Test fun voidingAGradedQuestionRebuildsMasteryAndTheReviewDate() {
        val first = a.attempt(1.0)
        val passed = first.attempt(1.0, start + day, q)
        assertTrue(passed.progress.passed)
        val repaired = passed.voidQuestion(q.id)
        assertEquals(passed.lines.last().copy(voided = true), repaired.lines.last())
        assertEquals(first.progress, repaired.progress)
        assertFalse(repaired.progress.passed)
        assertNull(repaired.progress.next)
        val review = passed.attempt(0.0, start + 12 * day)
        assertTrue(review.waiting)
        val restored = review.voidQuestion(review.lines.last().quiz!!.id)
        assertEquals(passed.progress, restored.progress)
        assertFalse(restored.waiting)
    }

    @Test fun voidingAnEarlierCardPreservesLaterDecisionsAndPendingWork() {
        val wrong = a.attempt(0.0)
        val next = wrong.attempt(1.0, start + day, q)
        assertTrue(next.voidQuestion(q.id).waiting)
        val pending = next.present(q.copy(id = masteryId()))
        val restored = pending.voidQuestion(q.id)
        assertEquals(pending.pending, restored.pending)
        assertFalse(restored.waiting)
        val explained = next.attempt(0.5, start + 2 * day).copy(waiting = false)
        assertFalse(explained.voidQuestion(q.id).waiting)
    }

    @Test fun confirmationStillReachesTheGateAtItsOriginalCapacityAndTime() {
        val first = b.attempt(1.0)
        val original = first.attempt(1.0, start + day, q).confirm(start + 2 * day)
        assertEquals(1, original.lines.last().simulated)
        val repaired = original.copy(capacity = 5).voidQuestion(q.id)
        val expected = first.confirm(start + 2 * day)
        assertTrue(repaired.claimed)
        assertTrue(repaired.progress.passed)
        assertEquals(expected.progress, repaired.progress)
        assertEquals(first.progress, repaired.undoConfirmation().progress)
        val after = repaired.attempt(0.0, start + 20 * day)
        assertEquals(expected.copy(capacity = 5).attempt(0.0, start + 20 * day).progress, after.progress)
        assertEquals(2, after.progress.attempts)
    }
}
