package org.deeptutor.lite

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class OutlineChangesTest {
    private val a = StudyPoint("曲线", "基础", StudyType.MEMORY, 2)
    private val b = StudyPoint("切向量", "计算", StudyType.PROCEDURE, 4)
    private val c = StudyPoint("曲率", "计算", StudyType.PROCEDURE, 3)

    private fun parse(raw: String, base: List<StudyPoint> = emptyList(), original: List<StudyPoint> = base) =
        OutlineChanges.parse(JSONArray(raw), base, original)

    @Test fun firstDraftAcceptsOldFormatAndRejectsMalformedValues() {
        val point = parse("""[{"name":"曲面"}]""").single()
        assertEquals("课程内容", point.module)
        assertEquals(StudyType.MEMORY, point.type)
        assertEquals(3, point.capacity)
        for (raw in listOf(
            "[]", "[null]", "[{}]", """[{"name":null}]""", """[{"name":" "}]""",
            """[{"ref":0}]""", """[{"ref":2}]""", """[{"ref":"1"}]""", """[{"ref":null}]""",
            """[{"ref":1.5}]""", """[{"ref":1,"type":"concept"}]""", """[{"ref":1,"module":12}]""",
            """[{"ref":1,"capacity":2.1}]""", """[{"ref":1,"capacity":0}]""", """[{"ref":1,"capacity":6}]""",
            """[{"ref":1},{"ref":1}]""", """[{"ref":1},{"name":"曲线"}]"""
        )) {
            assertThrows(raw, IllegalArgumentException::class.java) { parse(raw, listOf(a)) }
        }
        val points = JSONArray()
        repeat(80) { points.put(org.json.JSONObject().put("name", "知识点 $it")) }
        assertEquals(80, OutlineChanges.parse(points, emptyList(), emptyList()).size)
        points.put(org.json.JSONObject().put("name", "超出范围"))
        assertThrows(IllegalArgumentException::class.java) { OutlineChanges.parse(points, emptyList(), emptyList()) }
    }

    @Test fun referencesUseLatestDraftEvenWhenANameMatchesAnotherPoint() {
        val draft = parse("""[{"ref":2},{"ref":1},{"name":"导数"}]""", listOf(a, b))
        val next = parse("""[{"ref":1,"name":"曲线"},{"ref":3}]""", draft, listOf(a, b))
        assertEquals(listOf(b.copy(name = a.name), draft[2]), next)
        val repeated = listOf(a, b.copy(name = a.name))
        assertThrows(IllegalArgumentException::class.java) { parse("""[{"name":"曲线"}]""", repeated) }
        assertEquals(repeated.reversed(), parse("""[{"ref":2},{"ref":1}]""", repeated))
    }

    @Test fun reorderingPreservesTheActualAnswerHistoryAndPendingCard() {
        val q = StudyQuestion("求导数", emptyList(), "2", "代入公式。")
        val active = b.confirm(1700000000000).present(q)
        val original = listOf(a, active)
        val moved = parse("""[{"name":"切向量","module":"复习","capacity":1},{"ref":1}]""", original)
        assertEquals(active.copy(module = "复习", capacity = 1), moved.first())
        assertEquals(active.progress, moved.first().progress)
        assertSame(q, moved.first().pending)
        val latest = active.grade(q.id, "3", 0.0, 1700000100000)
        assertThrows(IllegalArgumentException::class.java) { OutlineChanges.verify(listOf(a, latest), moved) }
    }

    @Test fun aRevisionCannotDropReplaceOrFabricateARecordedPoint() {
        for (old in listOf(a.copy(waiting = true), a.copy(lines = listOf(StudyLine("教材摘录"))), a.confirm(100L))) {
            val original = listOf(old, b)
            for (raw in listOf(
                """[{"ref":2}]""", """[{"ref":2,"name":"曲线"}]""",
                """[{"ref":1,"name":"曲面"}]""", """[{"ref":1,"type":"procedure"}]"""
            )) {
                assertThrows(IllegalArgumentException::class.java) { parse(raw, original) }
            }
            assertThrows(IllegalArgumentException::class.java) { OutlineChanges.verify(original, listOf(a, b)) }
            assertThrows(IllegalArgumentException::class.java) {
                OutlineChanges.verify(original, listOf(old, b.copy(waiting = true)))
            }
        }
    }

    @Test fun previewSeparatesRealMovesFromInsertionsAndRemovals() {
        val original = listOf(a, b, c)
        assertTrue(OutlineChanges.describe(original, original).isEmpty())
        val added = StudyPoint("曲面", "几何", StudyType.MEMORY, 1)
        val changes = OutlineChanges.describe(original, listOf(added, a, b))
        assertEquals(2, changes.size)
        assertTrue(changes.any { "曲率" in it && "移除" in it })
        assertTrue(changes.any { "曲面" in it && "新增" in it })
        val reordered = OutlineChanges.describe(original, listOf(b, c, a))
        assertTrue("曲线" in reordered.single() && "第 3 位" in reordered.single())
        val modified = parse("""[{"ref":1,"module":"先修","name":"法线","type":"procedure","capacity":4}]""", listOf(a))
        val detail = OutlineChanges.describe(listOf(a), modified).single()
        for (value in listOf("曲线", "法线", "基础", "先修", "记忆型", "操作型", "2 题", "4 题")) {
            assertTrue(value in detail)
        }
    }
}
