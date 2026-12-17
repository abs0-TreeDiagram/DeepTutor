package org.deeptutor.lite

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

class StudyNoteTest {
    @get:Rule val temp = TemporaryFolder()
    private val line = StudyLine("几何意义")
    private val p = StudyPoint("法曲率", "曲面", StudyType.MEMORY, 3, lines = listOf(line))
    private val c = MasteryCourse("微分几何", "", "", listOf(p), confirmed = true, archived = true)
    private val n = StudyNote(course = c.id, point = p.id, origin = noteFolder(c, p), body = "批注",
        quote = line.text, markdown = "**几何意义**", style = "underline", sourceCourse = c.id,
        session = c.id, message = line.id, prefix = "这就是", start = 3, created = 10, updated = 11)

    @Test fun roundTripAndMoveAcrossChapters() {
        assertEquals(n, StudyNote.decode(n.encode()))
        val s = MasteryStore(temp.root)
        s.save(c)
        s.notes.save(n)
        val moved = c.copy(points = listOf(p.copy(module = "新章节", name = "新标题")))
        s.save(moved)
        val courses = s.load { fail(it) }
        assertEquals(n, s.notes.load(courses) { fail(it) }.single())
        assertEquals("微分几何 / 新章节 / 新标题", noteFolder(moved, moved.points.first()))
        assertEquals("微分几何 / 曲面 / 法曲率", n.origin)
    }

    @Test fun removedPointAndSameNameDoNotRebindEvenAfterRestart() {
        val s = MasteryStore(temp.root)
        s.notes.save(n)
        val fresh = c.copy(points = listOf(p.copy(id = masteryId(), lines = emptyList())))
        s.save(fresh)
        val result = s.notes.load(listOf(fresh)) { fail(it) }.single()
        assertEquals(n.detach().copy(point = ""), result)
        assertEquals(result, s.notes.load(listOf(c)) { fail(it) }.single())
        s.notes.remove(n.id)
        assertTrue(s.notes.load(listOf(c)) { fail(it) }.isEmpty())
    }

    @Test fun deletingArchivedCourseByDefaultPreservesSketchAndSourceCopy() {
        val s = MasteryStore(temp.root)
        s.save(c)
        s.notes.save(n.copy(image = "/9j/"))
        s.delete(c.id, false)
        assertTrue(s.load { fail(it) }.isEmpty())
        assertEquals(n.detach().copy(course = "", point = "", image = "/9j/"),
            s.notes.load(emptyList()) { fail(it) }.single())
    }

    @Test fun interruptedPurgeOnlyRemovesCurrentCourseNotes() {
        val s = MasteryStore(temp.root)
        s.save(c)
        val reassigned = n.copy(id = masteryId(), course = "", point = "")
        val separate = StudyNote(title = "独立笔记")
        listOf(n, reassigned, separate).forEach(s.notes::save)
        Files.move(File(temp.root, "${c.id}.json").toPath(), File(temp.root, "${c.id}.purge").toPath())
        val restart = MasteryStore(temp.root)
        assertTrue(restart.load { fail(it) }.isEmpty())
        assertEquals(listOf(reassigned.detach(), separate), restart.notes.load(emptyList()) { fail(it) })
        assertFalse(File(temp.root, "${c.id}.purge").exists())
    }

    @Test fun corruptCourseDoesNotOrphanNotesOrTriggerDeletion() {
        val s = MasteryStore(temp.root)
        s.notes.save(n)
        File(temp.root, "${c.id}.json").writeText("invalid")
        var warned = false
        val courses = s.load { warned = true }
        assertTrue(warned)
        assertEquals(n, s.notes.load(courses) { fail(it) }.single())
        assertTrue(runCatching { s.delete("../x", true) }.isFailure)
    }

    @Test fun unreadableNoteDoesNotPreventCleanupOfOtherNotes() {
        val s = MasteryStore(temp.root)
        s.save(c)
        s.notes.save(n)
        val bad = File(temp.root, "notes/${masteryId()}.json")
        bad.writeText("invalid")
        assertFalse(s.delete(c.id, true))
        assertTrue(s.load { }.isEmpty())
        assertTrue(s.notes.load(emptyList()) { }.isEmpty())
        assertEquals("invalid", bad.readText())
        assertTrue(File(temp.root, "${c.id}.purge").exists())
    }
}
