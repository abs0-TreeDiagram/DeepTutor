package org.deeptutor.lite

import android.util.AtomicFile
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.security.MessageDigest
import kotlin.math.sqrt
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal fun normalized(a: FloatArray): FloatArray {
    val mag = sqrt(a.sumOf { it.toDouble() * it }).toFloat()
    require(mag.isFinite() && mag > 0f) { "向量数据异常，请检查模型。" }
    return FloatArray(a.size) { a[it] / mag }
}

internal fun combineRanks(keywords: List<Int>, semantic: List<Int>, limit: Int): List<Int> {
    val scores = linkedMapOf<Int, Double>()
    for (ranking in listOf(keywords, semantic)) {
        ranking.distinct().forEachIndexed { i, page -> scores[page] = (scores[page] ?: 0.0) + 1.0 / (12 + i) }
    }
    return scores.keys.sortedByDescending { scores[it] }.take(limit)
}

/** Optional page vectors, specific to both the model and the original PDF. */
internal class SemanticIndex(private val folder: File, private val kb: KnowledgeStore, private val api: ModelApi) {
    private fun file(id: String): AtomicFile {
        require(id.matches(Regex("[a-f0-9]{64}")))
        return AtomicFile(File(folder, "vectors-$id.bin"))
    }
    private fun fingerprint(config: ModelConfig): String =
        MessageDigest.getInstance("SHA-256").digest(("v1\n" + endpoint(config.url) + "\n" + config.embedding).toByteArray())
            .joinToString("") { "%02x".format(it) }
    fun clear(id: String) = file(id).delete()
    fun present(id: String, config: ModelConfig): Boolean =
        config.embedding.isNotBlank() && runCatching { DataInputStream(file(id).openRead()).use { it.readUTF() == fingerprint(config) } }.getOrDefault(false)

    suspend fun build(book: Book, config: ModelConfig, report: (String) -> Unit) {
        require(config.embedding.isNotBlank()) { "请先设置向量模型。" }
        val output = file(book.id)
        val stream = output.startWrite()
        try {
            var dimension = 0
            val data = DataOutputStream(stream.buffered())
            data.writeUTF(fingerprint(config))
            for (batch in (1..book.pages).chunked(8)) {
                currentCoroutineContext().ensureActive()
                report("正在建立语义索引，处理第 ${batch.first()} 至 ${batch.last()} 页，共 ${book.pages} 页。")
                val content = batch.map { it to kb.pageText(book.id,it).take(2400) }.filter { it.second.isNotBlank() }
                if (content.isEmpty()) continue
                val vectors = api.embed(config,content.map { it.second })
                for ((i,vec) in vectors.withIndex()) {
                    if (dimension == 0) { dimension = vec.size; data.writeInt(dimension) }
                    require(vec.size == dimension) { "模型返回的向量长度不一致。" }
                    data.writeInt(content[i].first)
                    normalized(vec).forEach { data.writeFloat(it) }
                }
            }
            require(dimension != 0) { "教材没有可用的正文。" }
            data.writeInt(0)
            data.flush()
            output.finishWrite(stream)
        } catch (e: Throwable) {
            output.failWrite(stream)
            throw e
        }
    }

    suspend fun search(id: String, query: String, limit: Int, config: ModelConfig): List<Passage> {
        val keywords = kb.search(id, query, limit * 2)
        if (!present(id,config)) return keywords.take(limit)
        val queryVec = normalized(api.embed(config, listOf(query.take(2000))).single())
        val pages = DataInputStream(file(id).openRead().buffered()).use { input ->
            check(input.readUTF() == fingerprint(config))
            require(input.readInt() == queryVec.size) { "向量长度不匹配，请重建索引。" }
            val scores = mutableListOf<Pair<Int,Float>>()
            while (true) {
                val n = input.readInt()
                if (n == 0) break
                var score = 0f
                for (v in queryVec) score += v * input.readFloat()
                scores.add(n to score)
            }
            scores.sortedByDescending { it.second }.take(limit * 2).map { it.first }
        }
        val title = kb.books().first { it.id == id }.title
        return combineRanks(keywords.map { it.page },pages,limit).map { n ->
            keywords.firstOrNull { it.page == n } ?: Passage(title,n,kb.pageText(id,n).take(1400))
        }
    }
}
