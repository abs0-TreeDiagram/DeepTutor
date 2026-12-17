package org.deeptutor.lite

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal data class Grounding(val text: String, val pages: List<PageLink>, val image: ByteArray?)

private const val MATERIAL_CHARS = 16_000

internal suspend fun courseMaterials(
    c: MasteryCourse, query: String, image: Boolean, outline: Boolean,
    search: suspend (String, String, Int) -> List<Passage>,
    imageFor: suspend (String, Int) -> ByteArray
): Grounding = withContext(Dispatchers.IO) {
    val ids = c.bookIds
    if (ids.isEmpty()) return@withContext Grounding("", emptyList(), null)
    val matches = ids.map { id ->
        ensureActive()
        val ranked = search(id, query, 5).take(5)
        val front = if (outline) search(id, "", 3).take(3) else emptyList()
        // For multiple books, include a topical hit from each before further introductory pages.
        val passages = if (ids.size == 1) front + ranked else ranked.take(1) + front.take(1) +
            ranked.drop(1) + front.drop(1)
        passages.distinctBy { it.page }.map { PageLink(it.title, it.page, id) to it.text }
    }.filter { it.isNotEmpty() }
    require(matches.isNotEmpty()) {
        "未找到相关材料。可以在提问中加入原书用词，或返回课程大纲选择其他教材。"
    }

    // Take turns across books. Do not let the first book consume the entire budget.
    val usual = if (outline) 8 else 5
    val selected = buildList {
        for (rank in 0 until usual) {
            for (book in matches) {
                book.getOrNull(rank)?.let { add(it) }
                if (size == maxOf(usual, matches.size)) return@buildList
            }
        }
    }
    val refs = selected.map { it.first }
    val first = refs.first()
    val attach = image && !outline
    val excerpt = buildString {
        if (attach) appendLine("已附《${first.title}》PDF 第 ${first.page} 页原图。")
        val slot = (MATERIAL_CHARS - length) / selected.size
        for ((ref, text) in selected) {
            val heading = "《${ref.title.take(slot / 3)}》PDF 第 ${ref.page} 页"
            val room = minOf(1500, slot - heading.length - 2)
            require(room > 0) { "所选教材过多，无法同时保留页码和正文，请减少本次选用的教材。" }
            appendLine(heading)
            appendLine(text.take(room))
        }
    }
    Grounding(excerpt, refs, if (attach) imageFor(first.bookId, first.page) else null)
}
