package org.deeptutor.lite

import android.content.Context
import android.util.AtomicFile
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

private fun AtomicFile.replace(bytes: ByteArray) {
    val stream = startWrite()
    try {
        stream.write(bytes)
        finishWrite(stream)
    } catch (ex: Throwable) {
        failWrite(stream)
        throw ex
    }
}

private fun preferenceKey(value: String) = value.trim().replace(Regex("\\s+"), " ").lowercase()

/** Each record has its own clock. Only the private app directory holds the replica ID. */
class MemoryStore(context: Context) {
    private val dir = File(context.noBackupFilesDir, "learner-memory")
    private val data = AtomicFile(File(dir, "memory.json"))
    private val backup = AtomicFile(File(dir, "undo.json"))
    private val settings = context.getSharedPreferences("learner-memory", Context.MODE_PRIVATE)
    private val replica: String = settings.getString("replica", null) ?: run {
        val id = UUID.randomUUID().toString().replace("-", "")
        settings.edit().putString("replica", id).apply()
        id
    }
    private val enabledState = MutableStateFlow(settings.getBoolean("enabled", true))
    internal val enabled = enabledState.asStateFlow()
    private val rows = MutableStateFlow<List<MemoryEntry>>(emptyList())
    internal val entries = rows.asStateFlow()
    private val canUndoState = MutableStateFlow(false)
    internal val canUndo = canUndoState.asStateFlow()
    internal val readFailed: Boolean

    init {
        readFailed = try {
            if (data.baseFile.exists() || File(data.baseFile.path + ".bak").exists()) {
                rows.value = data.openRead().use { MemoryExchange.decode(it) }
            }
            canUndoState.value = backup.baseFile.exists()
            false
        } catch (_: Exception) {
            // Never replace a damaged store with an empty collection.
            true
        }
    }

    internal fun setEnabled(enabled: Boolean) {
        settings.edit().putBoolean("enabled", enabled).apply()
        enabledState.value = enabled
    }

    fun contextText(): String {
        if (!enabledState.value || readFailed) return ""
        val current = rows.value.filterNot { it.deleted }.groupBy { it.doc }
        return buildString {
            for (key in listOf(PREFS, "L3/profile", "L3/scope", "L3/recent")) {
                val lines = current[key]?.map { it.text }?.distinct()?.takeLast(32) ?: continue
                appendLine("【${memoryLabels[key]}】")
                for (line in lines.asReversed()) {
                    if (length + line.length + 4 > 6000) continue
                    appendLine("- $line")
                }
            }
        }.trim()
    }

    @Synchronized
    fun rememberPreference(text: String): Boolean =
        add(listOf(MemoryEntry.create(replica, PREFS, text))) > 0

    internal fun create(doc: String, text: String): MemoryEntry = MemoryEntry.create(replica, doc, text)

    @Synchronized
    internal fun add(new: List<MemoryEntry>): Int {
        val seen = rows.value.filterNot { it.deleted }.map { it.doc to preferenceKey(it.text) }.toMutableSet()
        val pending = new.filter { seen.add(it.doc to preferenceKey(it.text)) }
        if (pending.isNotEmpty()) save(rows.value + pending)
        return pending.size
    }

    @Synchronized
    internal fun edit(entry: MemoryEntry, replacement: String?) {
        require(entry in rows.value && !entry.deleted) { "此条记忆已经变更，请重新打开。" }
        if (replacement?.trim() == entry.text) return
        if (replacement != null) {
            require(rows.value.none { !it.deleted && it.id != entry.id && it.doc == entry.doc &&
                preferenceKey(it.text) == preferenceKey(replacement) }) { "已有相同内容。" }
        }
        save(rows.value.map { if (it.id == entry.id) it.edited(replica, replacement) else it })
    }

    internal fun export(output: OutputStream) {
        check(!readFailed) { "本地记忆文件无法读取。" }
        output.write(MemoryExchange.encode(rows.value))
    }

    internal fun preview(input: InputStream): MemoryPlan =
        MemoryExchange.plan(rows.value, MemoryExchange.decode(input))

    @Synchronized
    internal fun apply(plan: MemoryPlan, decisions: Map<String, Boolean>): Boolean {
        check(plan.base == rows.value) { "预览后本地记忆已更改，请重新导入。" }
        val result = plan.resolve(replica, decisions)
        if (result == rows.value) return false
        save(result, keepBackup = true)
        return true
    }

    @Synchronized
    internal fun undo() {
        check(canUndoState.value) { "没有可撤销的导入。" }
        val before = backup.openRead().use { MemoryExchange.decode(it) }
        save(MemoryExchange.undo(replica, rows.value, before))
    }

    private fun save(next: List<MemoryEntry>, keepBackup: Boolean = false) {
        check(!readFailed) { "本地记忆文件无法读取，已停止写入。" }
        val bytes = MemoryExchange.encode(next)
        if (keepBackup) backup.replace(MemoryExchange.encode(rows.value))
        else {
            backup.delete()
            canUndoState.value = false
        }
        data.replace(bytes)
        rows.value = next
        canUndoState.value = keepBackup
    }

    internal fun suggestions(content: String): List<MemoryEntry> {
        val start = content.indexOf('[')
        val end = content.lastIndexOf(']')
        require(start >= 0 && end >= start && end - start <= 32_768) { "模型未返回有效的摘要，请重试。" }
        val items = JSONArray(content.substring(start, end + 1))
        return (0 until minOf(items.length(), 12)).mapNotNull { index ->
            val row = items.optJSONObject(index) ?: return@mapNotNull null
            val doc = row.optString("doc")
            if (doc !in listOf("L2/chat", "L3/recent", "L3/scope", "L3/profile")) return@mapNotNull null
            val text = (row.opt("text") as? String)?.trim() ?: return@mapNotNull null
            if (!validMemoryText(text, 250)) return@mapNotNull null
            val refs = if (doc == "L2/chat") emptyList() else listOf("chat")
            MemoryEntry.create(replica, doc, text, refs)
        }.distinctBy { it.doc to preferenceKey(it.text) }
    }
}
