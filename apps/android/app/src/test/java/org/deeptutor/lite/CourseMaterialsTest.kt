package org.deeptutor.lite

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CourseMaterialsTest {
    private val course = MasteryCourse("几何", "", "a", emptyList())
    private val noImage: suspend (String, Int) -> ByteArray = { _, _ -> error("无需附图") }

    @Test fun oldCourseRetainsItsBookAndHistoricalCitationsSurviveRebinding() {
        val legacy = MasteryJson.encode(course)
        assertFalse("additionalBooks" in legacy)
        val original = MasteryJson.decode(legacy)
        assertEquals(listOf("a"), original.bookIds)
        val cited = PlanMessage("商议", sources = listOf(PageLink("甲", 7, "a")))
        val changed = original.copy(planning = listOf(cited)).withBooks(listOf("b", "", "c", "b"))
        assertEquals(listOf("b", "c"), changed.bookIds)
        assertEquals("b", changed.bookId)
        val restored = MasteryJson.decode(MasteryJson.encode(changed))
        assertEquals(changed, restored)
        val unbound = restored.withBooks(emptyList())
        assertEquals("", unbound.bookId)
        assertTrue(unbound.bookIds.isEmpty())
        assertEquals(cited, unbound.planning.single())
    }

    @Test fun noBooksSkipsSearchAndAnEmptyResultFromAllSelectedBooksFailsClearly() = runBlocking {
        val empty = courseMaterials(course.withBooks(emptyList()), "", true, false,
            { _, _, _ -> error("无需检索") }, noImage)
        assertEquals(Grounding("", emptyList(), null), empty)
        val result = runCatching {
            courseMaterials(course, "曲率", true, false, { _, _, _ -> emptyList() }, noImage)
        }
        assertTrue(result.exceptionOrNull() is IllegalArgumentException)
    }

    @Test fun legacyPageWithNoBookIdKeepsTheOriginalBookWhenSelectionChanges() {
        val lesson = StudyLine("讲解", sources = listOf(PageLink("甲", 7), PageLink("乙", 9, "b")))
        val point = StudyPoint("曲率", "几何", StudyType.MEMORY, 2, lines = listOf(lesson))
        val legacy = JSONObject(MasteryJson.encode(course.copy(points = listOf(point))))
        legacy.getJSONArray("points").getJSONObject(0).getJSONArray("lines").getJSONObject(0)
            .getJSONArray("sources").getJSONObject(0).remove("bookId")
        val loaded = MasteryJson.decode(legacy.toString())
        val changed = loaded.withBooks(listOf("c", "a"))
        assertEquals(loaded.points, changed.points)
        val refs = MasteryJson.decode(MasteryJson.encode(changed)).points.single().lines.single().sources
        assertEquals(listOf(PageLink("甲", 7, "a"), PageLink("乙", 9, "b")), refs)
    }

    @Test fun sharedPageNumbersStayDistinctAndOnlyFirstRelevantPageGetsAnImage() = runBlocking {
        val images = mutableListOf<Pair<String, Int>>()
        val bytes = byteArrayOf(5, 8)
        val result = courseMaterials(course.withBooks(listOf("x", "b", "a")), "曲率", true, false,
            { id, query, limit ->
                assertEquals("曲率", query)
                if (id == "x") emptyList() else (1..limit).map { Passage("书$id", it, "正文") }
            }, { id, page -> images.add(id to page); bytes })
        assertEquals(listOf(PageLink("书b", 1, "b"), PageLink("书a", 1, "a"), PageLink("书b", 2, "b"),
            PageLink("书a", 2, "a"), PageLink("书b", 3, "b")), result.pages)
        assertTrue("《书a》PDF 第 2 页" in result.text)
        assertEquals(listOf("b" to 1), images)
        assertArrayEquals(bytes, result.image)
    }

    @Test fun outlineIncludesBothPrefaceAndRelevantPagesAndDeduplicatesWithinEachBook() = runBlocking {
        val search: suspend (String, String, Int) -> List<Passage> = { id, query, _ ->
            val pages = if (query.isEmpty()) listOf(1, 2) else listOf(9, 2)
            pages.map { Passage(id, it, "正文") }
        }
        val single = courseMaterials(course, "曲率", true, true, search, noImage)
        assertEquals(listOf(1, 2, 9), single.pages.map { it.page })
        val multi = courseMaterials(course.withBooks(listOf("a", "b")), "曲率", true, true, search, noImage)
        assertEquals(listOf("a", "b", "a", "b", "a", "b"), multi.pages.map { it.bookId })
        assertEquals(listOf(9, 9, 1, 1, 2, 2), multi.pages.map { it.page })
        assertNull(multi.image)
    }

    @Test fun aLargeBookListGetsOneExcerptPerBookWithinTheTotalTextLimit() = runBlocking {
        val ids = (1..20).map { it.toString() }
        val result = courseMaterials(course.withBooks(ids), "曲率", false, false,
            { id, _, _ -> listOf(Passage("教材$id", 2, "第${id}册".repeat(2000))) }, noImage)
        assertEquals(ids, result.pages.map { it.bookId })
        assertTrue(ids.all { "第${it}册" in result.text })
        assertTrue(result.text.length <= 16_000)
    }
}
