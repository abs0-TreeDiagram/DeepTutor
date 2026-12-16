package org.deeptutor.lite

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.text.Normalizer
import kotlin.math.ln

/**
 * A compact local page index. Posting frequencies are grouped by physical page,
 * so even a long book can be searched with a sequential read and no resident
 * dictionary. A byte offset per page supports direct reads for the viewer.
 */
internal object KnowledgeIndex {
    private const val ROW_MAX = 2 * 1024 * 1024
    private const val SNIPPET = 1400
    private const val INDEX = "search.idx"
    private const val symbols = "∇∂∫∏∑∞∀∃"
    private val wordNoise = setOf("the", "a", "an", "is", "of", "to", "in", "and", "for", "on", "it")
    private const val noise = "了的和是吗有在与请么呢我说你给一个这此及对不"
    private val htmlTag = Regex("<[^<>\\n]{1,120}>")

    private fun key(token: String): Long =
        token.fold(0xCBF29CE484222325UL.toLong()) { h, c -> (h xor c.code.toLong()) * 0x100000001b3L }

    private fun terms(s: String, emit: (String) -> Unit) {
        val plain = Normalizer.normalize(s, Normalizer.Form.NFKC).lowercase().replace(htmlTag, " ")
        // Preserve script boundaries in mixed expressions such as Gauss曲率.
        var start = -1
        var previousHan = false
        for (i in 0..plain.length) {
            val c = plain.getOrNull(i) ?: ' '
            val han = Character.UnicodeScript.of(c.code) == Character.UnicodeScript.HAN
            if (!han && (c.isLetterOrDigit() || c == '_')) {
                if (start == -1) start = i
            } else {
                if (start != -1) {
                    if (i - start <= 100) plain.substring(start, i).takeIf { it !in wordNoise }?.let(emit)
                    start = -1
                }
                if (han && c !in noise || c in symbols) emit(c.toString())
                if (han && previousHan && (plain[i - 1] !in noise || c !in noise)) emit(plain.substring(i - 1, i + 1))
            }
            previousHan = han
        }
    }

    fun build(dir: File, pages: Int) {
        val rows = File(dir, "pages.jsonl")
        val idx = File(dir, INDEX)
        var searchable = false
        val offsets = LongArray(pages + 1)
        DataOutputStream(idx.outputStream().buffered()).use { out ->
            offsets.forEach { out.writeLong(0L) }
            rows.inputStream().buffered().use { input ->
                val buf = ByteArrayOutputStream()
                for (page in 1..pages) {
                    buf.reset()
                    var bytes = 0L
                    while (true) {
                        val next = input.read()
                        if (next == -1) break
                        bytes++
                        if (next == 10) break
                        require(bytes <= ROW_MAX) { "教材中有过长的段落。" }
                        buf.write(next)
                    }
                    offsets[page] = offsets[page - 1] + bytes
                    val row = JSONObject(buf.toString("UTF-8"))
                    require(row.getInt("page") == page) { "物理页码不连续。" }
                    val files = row.optJSONArray("images")
                    if (files != null) for (i in 0 until files.length()) {
                        val path = files.getString(i)
                        require(imageName.matches(path) && File(dir, path).isFile) { "第 " + page + " 页缺少插图。" }
                    }
                    val counts = HashMap<Long, Int>()
                    var length = 0
                    val body = row.getString("text")
                    terms(body) { term ->
                        val code = key(term)
                        counts[code] = (counts[code] ?: 0) + 1
                        length++
                    }
                    if (body.isNotBlank() || (files?.length() ?: 0) > 0) searchable = true
                    out.writeInt(length)
                    out.writeInt(counts.size)
                    for ((hash, count) in counts) {
                        out.writeLong(hash)
                        out.writeInt(count)
                    }
                }
                require(input.read() < 0) { "页码数据超出 PDF 页数。" }
            }
        }
        require(searchable) { "教材缺少可定位到原页的解析结果。" }
        RandomAccessFile(idx, "rw").use { out -> offsets.forEach { out.writeLong(it) } }
    }

    fun read(dir: File, page: Int): JSONObject {
        val (start, end) = RandomAccessFile(File(dir, INDEX), "r").use { index ->
            index.seek((page - 1L) * Long.SIZE_BYTES)
            index.readLong() to index.readLong()
        }
        require(end - start in 1L..(ROW_MAX + 1L)) { "页码索引异常，请重新导入。" }
        val buf = ByteArray((end - start).toInt())
        RandomAccessFile(File(dir, "pages.jsonl"), "r").use { pdf ->
            pdf.seek(start)
            pdf.readFully(buf)
        }
        return JSONObject(buf.toString(Charsets.UTF_8))
    }

    private fun snippet(text: String, terms: Collection<String>): String {
        if (text.length <= SNIPPET) return text
        val pos = terms.sortedByDescending { it.length }.firstNotNullOfOrNull { term ->
            text.indexOf(term, ignoreCase = true).takeIf { it >= 0 }
        } ?: 0
        val start = (pos - SNIPPET / 3).coerceIn(0, text.length - SNIPPET)
        return (if (start > 0) "…" else "") + text.substring(start, start + SNIPPET) +
            if (start + SNIPPET < text.length) "…" else ""
    }

    fun search(dir: File, book: Book, query: String, limit: Int): List<Passage> {
        if (limit <= 0) return emptyList()
        val needles = linkedMapOf<Long, String>()
        terms(query.take(1500)) { if (needles.size < 100) needles[key(it)] = it }
        val n = book.pages
        val hits = needles.keys.associateWith { IntArray(n) }
        val lengths = IntArray(n)
        if (hits.isNotEmpty()) {
            File(dir, INDEX).inputStream().use { raw ->
                raw.channel.position((n + 1L) * Long.SIZE_BYTES)
                DataInputStream(raw.buffered(65536)).use { input ->
                    for (i in 0 until n) {
                        lengths[i] = input.readInt()
                        repeat(input.readInt()) {
                            val pages = hits[input.readLong()]
                            val frequency = input.readInt()
                            if (pages != null) pages[i] = frequency
                        }
                    }
                }
            }
        }
        val average = maxOf(1.0, lengths.average())
        val scores = DoubleArray(n)
        for ((k, counts) in hits) {
            val df = counts.count { it != 0 }
            val weight = if (needles.getValue(k).length == 1 && hits.size > 1) 0.2 else 1.0
            val idf = ln(1.0 + (n - df + 0.5) / (df + 0.5)) * weight
            counts.forEachIndexed { i, tf ->
                if (tf != 0) scores[i] += idf * 2.2 * tf / (tf + 1.2 * (0.25 + 0.75 * lengths[i] / average))
            }
        }
        return scores.indices.asSequence().filter { scores[it] > 0 || query.isBlank() }
            .sortedByDescending { scores[it] }.mapNotNull { i ->
                val text = read(dir, i + 1).getString("text")
                if (text.isBlank()) null else Passage(book.title, i + 1, snippet(text, needles.values))
            }.take(minOf(50, limit)).toList()
    }
}
