package org.deeptutor.lite

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.InputStream
import java.security.SecureRandom

internal const val MAX_MEMORY_BYTES = 8 * 1024 * 1024
internal const val PREFS = "L3/preferences"
internal val memoryLabels = linkedMapOf(
    PREFS to "个人偏好",
    "L3/profile" to "个人背景",
    "L3/scope" to "知识范围",
    "L3/recent" to "近期学习",
    "L2/chat" to "对话摘要",
    "L2/quiz" to "练习摘要",
    "L2/kb" to "知识库摘要",
    "L2/book" to "阅读摘要",
    "L2/notebook" to "笔记摘要",
    "L2/partner" to "伙伴摘要",
    "L2/cowriter" to "写作摘要"
)

private val entryIdPattern = Regex("m_[0-9A-HJKMNP-TV-Z]{26}")
private val replicaPattern = Regex("[a-f0-9]{32}")
private val forbidden = Regex("[\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]")
private val footnoteEnd = Regex("\\[\\^\\d+]$")
private val random = SecureRandom()

private fun newMemoryId(): String {
    val alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    val now = System.currentTimeMillis()
    return buildString {
        append("m_")
        for (i in 9 downTo 0) append(alphabet[((now shr (i * 5)) and 31).toInt()])
        repeat(16) { append(alphabet[random.nextInt(32)]) }
    }
}

internal fun validMemoryText(s: String, limit: Int = 4096): Boolean =
    s.isNotBlank() && s == s.trim() && s.length <= limit && !forbidden.containsMatchIn(s)

private fun JSONObject.str(key: String): String =
    get(key) as? String ?: throw IllegalArgumentException("记忆字段格式错误。")

private fun checkCounter(n: Any): Int {
    require(n is Int && n in 1..1_000_000_000) { "记忆版本无效。" }
    return n
}

internal data class MemoryEntry(
    val id: String,
    val doc: String,
    val section: String,
    val text: String,
    val refs: List<String>,
    val deleted: Boolean,
    val clock: Map<String, Int>
) {
    init {
        require(entryIdPattern.matches(id) && doc in memoryLabels) { "记忆编号或分类无效。" }
        require(clock.size in 1..128 && clock.keys.all(replicaPattern::matches)) { "记忆设备标识无效。" }
        clock.values.forEach { checkCounter(it) }
        if (deleted) {
            require(section.isEmpty() && text.isEmpty() && refs.isEmpty()) { "删除记录不应含有正文。" }
        } else {
            require(validMemoryText(section, 180) && validMemoryText(text) && !footnoteEnd.containsMatchIn(text)) {
                "请输入 1 到 4096 个字符的单行内容，末尾不能使用脚注标记。"
            }
            require(refs.size <= 512 && refs.distinct() == refs && refs.all { validMemoryText(it, 1024) }) {
                "记忆出处格式无效。"
            }
        }
    }

    fun sameData(other: MemoryEntry) = other == copy(clock = other.clock)

    fun edited(replica: String, value: String?) = copy(
        text = value?.trim().orEmpty(), refs = if (value == null) emptyList() else refs,
        section = if (value == null) "" else section, deleted = value == null,
        clock = clock.bump(replica)
    )

    fun json(): JSONObject = JSONObject().put("id", id).put("doc", doc).put("section", section)
        .put("text", text).put("refs", JSONArray(refs)).put("deleted", deleted)
        .put("clock", JSONObject(clock))

    companion object {
        fun create(replica: String, doc: String, text: String, refs: List<String> = emptyList()): MemoryEntry {
            val section = if (doc == PREFS) "Preferences" else memoryLabels.getValue(doc)
            return MemoryEntry(newMemoryId(), doc, section, text.trim(), refs, false, mapOf(replica to 1))
        }

        fun parse(j: JSONObject): MemoryEntry {
            val arr = j.getJSONArray("refs")
            val vector = j.getJSONObject("clock")
            return MemoryEntry(
                j.str("id"), j.str("doc"), j.str("section"), j.str("text"),
                List(arr.length()) { arr.get(it) as? String ?: error("记忆出处格式无效。") },
                j.get("deleted") as? Boolean ?: error("记忆状态无效。"),
                vector.keys().asSequence().associateWith { checkCounter(vector.get(it)) }
            )
        }
    }
}

private fun Map<String, Int>.bump(replica: String) = this + (replica to (getOrDefault(replica, 0) + 1))

private fun mergedClock(a: MemoryEntry, b: MemoryEntry) =
    (a.clock.keys + b.clock.keys).associateWith {
        maxOf(a.clock.getOrDefault(it, 0), b.clock.getOrDefault(it, 0))
    }

internal data class MemoryConflict(val here: MemoryEntry, val incoming: MemoryEntry)

internal data class MemoryPlan(
    val base: List<MemoryEntry>,
    val result: List<MemoryEntry>,
    val conflicts: List<MemoryConflict>,
    val changed: List<MemoryEntry>
) {
    fun resolve(replica: String, decisions: Map<String, Boolean>): List<MemoryEntry> {
        val chosen = conflicts.associate { (a, b) ->
            val preferOther = requireNotNull(decisions[a.id]) { "请先处理所有冲突。" }
            a.id to (if (preferOther) b else a).copy(clock = mergedClock(a, b).bump(replica))
        }
        return result.map { chosen[it.id] ?: it }
    }
}

internal object MemoryExchange {
    fun encode(entries: List<MemoryEntry>): ByteArray {
        require(entries.size <= 12_000 && entries.distinctBy { it.id }.size == entries.size) {
            "条目过多或编号重复。"
        }
        val records = JSONArray()
        entries.forEach { records.put(it.json()) }
        return JSONObject().put("format", "dtmem").put("version", 1).put("entries", records)
            .toString().toByteArray().also { require(it.size <= MAX_MEMORY_BYTES) { "记忆包超过 8 MiB。" } }
    }

    fun decode(input: InputStream): List<MemoryEntry> {
        val raw = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            require(raw.size() + n <= MAX_MEMORY_BYTES) { "记忆包超过 8 MiB。" }
            raw.write(buf, 0, n)
        }
        val source = raw.toByteArray().decodeToString(throwOnInvalidSequence = true)
        checkDepth(source)
        val tokener = JSONTokener(source)
        val json = tokener.nextValue() as? JSONObject ?: error("请选择有效的 .dtmem 文件。")
        require(tokener.nextClean() == '\u0000' && json.str("format") == "dtmem" && json.get("version") == 1) {
            "不支持此记忆包版本。"
        }
        val records = json.getJSONArray("entries")
        require(records.length() <= 12_000) { "记忆包条目过多。" }
        val ids = hashSetOf<String>()
        return List(records.length()) {
            MemoryEntry.parse(records.getJSONObject(it)).also { row ->
                require(ids.add(row.id)) { "记忆包包含重复编号。" }
            }
        }
    }

    // org.json recursively parses arrays and objects, even in ignored extension fields.
    private fun checkDepth(source: String) {
        var depth = 0
        var quoted = false
        var escape = false
        for (c in source) {
            when {
                escape -> escape = false
                c == '\\' && quoted -> escape = true
                c == '"' -> quoted = !quoted
                !quoted && (c == '{' || c == '[') -> require(++depth <= 8) { "记忆包嵌套过深。" }
                !quoted && (c == '}' || c == ']') -> depth--
                !quoted && c in "'#/\u0000" -> error("记忆包格式错误。")
            }
        }
        require(depth == 0 && !quoted) { "记忆包不完整。" }
    }

    fun plan(local: List<MemoryEntry>, incoming: List<MemoryEntry>): MemoryPlan {
        val result = local.associateByTo(linkedMapOf()) { it.id }
        val clashes = mutableListOf<MemoryConflict>()
        val changed = mutableListOf<MemoryEntry>()
        for (b in incoming) {
            val a = result[b.id]
            if (a == null) {
                result[b.id] = b
                if (!b.deleted) changed += b
                continue
            }
            val union = mergedClock(a, b)
            when {
                a.sameData(b) -> result[a.id] = a.copy(clock = union)
                a.clock == b.clock -> clashes += MemoryConflict(a, b)
                union == a.clock -> Unit
                union == b.clock -> {
                    result[a.id] = b
                    changed += b
                }
                else -> clashes += MemoryConflict(a, b)
            }
        }
        return MemoryPlan(local, result.values.toList(), clashes, changed)
    }

    fun undo(replica: String, current: List<MemoryEntry>, before: List<MemoryEntry>): List<MemoryEntry> {
        val original = before.associateBy { it.id }
        return current.map { now ->
            val prior = original[now.id]
            when {
                prior == null && now.deleted -> now
                prior == null -> now.edited(replica, null)
                prior.sameData(now) -> now
                else -> prior.copy(clock = mergedClock(now, prior).bump(replica))
            }
        }
    }
}
