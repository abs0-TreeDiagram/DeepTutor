package org.deeptutor.lite

import androidx.compose.runtime.*
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

// Only completed exchanges live here. Never persist a copy of the main chat,
// or place side messages in ChatDatabase, StudyLine or the memory index.
internal class SideFiles(private val directory: File) {
    private fun file(key: SideTarget) = File(directory, "${key.owner}.${key.point}.json")

    fun read(key: SideTarget): List<SideExchange> {
        val file = file(key)
        if (!file.exists()) return emptyList()
        val rows = JSONArray(file.readText())
        return List(rows.length()) {
            val row = rows.getJSONObject(it)
            SideExchange(row.getString("question"), row.getString("reply"))
        }
    }

    fun write(key: SideTarget, rows: List<SideExchange>, active: () -> Boolean) = synchronized(lock) {
        if (active()) {
            if (rows.isEmpty()) Files.deleteIfExists(file(key).toPath())
            else file(key).saveJson(JSONArray(rows.map {
                JSONObject().put("question", it.question).put("reply", it.reply)
            }).toString())
        }
    }

    // The deletion marker in MasteryStore can replay this after a process exit.
    fun deleteOwner(owner: String, keep: Set<String>? = null) = synchronized(lock) {
        directory.listFiles().orEmpty().filter {
            val point = it.nameWithoutExtension.substringAfter('.')
            it.name.startsWith("$owner.") && it.extension in setOf("json", "tmp") &&
                (keep == null || point.isNotEmpty() && point !in keep)
        }.forEach { Files.deleteIfExists(it.toPath()) }
    }

    private companion object { val lock = Any() }
}

internal typealias SideModel = suspend (List<Message>, (String) -> Unit) -> String

internal class SideChats(
    private val scope: CoroutineScope, val files: SideFiles, private val model: SideModel
) {
    private val threads = mutableMapOf<SideTarget, SideThread>()
    var opened by mutableStateOf<SideThread?>(null)
        private set

    fun show(key: SideTarget) {
        opened = threads.getOrPut(key) { SideThread(key, scope, files, model) }
    }

    fun hide() { opened = null }

    fun forget(owner: String, keep: Set<String>? = null) {
        threads.keys.filter { it.owner == owner && (keep == null || it.point.isNotEmpty() && it.point !in keep) }
            .forEach { key ->
                if (opened?.key == key) hide()
                threads.remove(key)?.dispose()
            }
    }
}

internal class SideThread(
    val key: SideTarget, private val scope: CoroutineScope, private val files: SideFiles,
    private val model: SideModel
) {
    var draft by mutableStateOf("")
    var history by mutableStateOf<List<SideExchange>>(emptyList())
        private set
    var pending by mutableStateOf<SideExchange?>(null)
        private set
    var error by mutableStateOf("")
        private set
    var ready by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var generating by mutableStateOf(false)
        private set
    private var job: Job? = null
    @Volatile private var disposed = false

    init { load() }

    fun load() {
        if (busy || disposed || ready) return
        busy = true
        job = scope.launch {
            try {
                history = withContext(Dispatchers.IO) { files.read(key) }
                ready = true
                error = ""
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = "侧边对话读取失败，原记录已保留。" }
            finally { busy = false }
        }
    }

    fun ask(context: SideContext, retry: Boolean = false) {
        if (disposed || key != context.target || busy || !ready) return
        val question = if (retry) pending?.question ?: return else draft.trim()
        if (question.isEmpty()) return
        val request = context.request(history, question)
        if (!retry) draft = ""
        pending = SideExchange(question, "")
        error = ""
        busy = true
        generating = true
        job = scope.launch {
            val current = coroutineContext.job
            try {
                val output = StringBuilder()
                var last = 0L
                val reply = model(request) { piece ->
                    output.append(piece)
                    val now = System.nanoTime() / 1_000_000
                    if (now - last >= 75) {
                        val partial = SideExchange(question, output.toString())
                        scope.launch {
                            if (job === current && generating && current.isActive) pending = partial
                        }
                        last = now
                    }
                }
                ensureActive()
                check(reply.isNotBlank()) { "模型未返回文字，请重试。" }
                generating = false
                pending = SideExchange(question, reply)
                val rows = history + requireNotNull(pending)
                withContext(Dispatchers.IO) { files.write(key, rows) { !disposed } }
                history = rows
                pending = null
            } catch (e: CancellationException) {
                error = "已停止生成。"
                throw e
            } catch (e: Exception) {
                error = if (generating) readableError(e) else "未能保存侧边对话，请检查存储空间。"
            } finally {
                busy = false
                generating = false
            }
        }
    }

    fun stop() { if (generating) job?.cancel() }

    fun clear() {
        if (busy || disposed) return
        busy = true
        job = scope.launch {
            try {
                withContext(Dispatchers.IO) { files.write(key, emptyList()) { !disposed } }
                history = emptyList()
                pending = null
                error = ""
                ready = true
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = "未能清空侧边对话。" }
            finally { busy = false }
        }
    }

    fun dispose() {
        disposed = true
        job?.cancel()
    }
}
