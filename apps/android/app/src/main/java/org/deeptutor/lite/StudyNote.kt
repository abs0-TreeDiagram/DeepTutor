package org.deeptutor.lite

import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

// Same JSON fields and UTF-16 offsets as the desktop mastery notebook.
internal data class StudyNote(
    val id: String = masteryId(),
    val course: String = "", val point: String = "", val origin: String = "",
    val title: String = "", val body: String = "", val image: String = "",
    val quote: String = "", val markdown: String = "", val style: String = "plain",
    val sourceCourse: String = "", val session: String = "", val message: String = "",
    val start: Int = 0, val prefix: String = "", val suffix: String = "",
    val created: Long = 0, val updated: Long = 0
) {
    val excerpt get() = markdown.ifBlank { quote }
    val text get() = listOf(title, excerpt, body).filter { it.isNotBlank() }.joinToString("\n\n")
    val complete get() = text.isNotBlank() || image.isNotBlank()

    // Only send the information necessary to draw the ranges to the local renderer.
    fun anchor() = JSONObject().put("id", id).put("quote", quote).put("style", style)
        .put("start", start).put("prefix", prefix).put("suffix", suffix)

    fun encode(): String = anchor()
        .put("course", course).put("point", point).put("origin", origin)
        .put("title", title).put("body", body).put("image", image).put("markdown", markdown)
        .put("sourceCourse", sourceCourse).put("session", session).put("message", message)
        .put("created", created).put("updated", updated).toString()

    fun detach() = copy(sourceCourse = "", session = "", message = "", prefix = "", suffix = "", start = 0)

    fun reconcile(c: MasteryCourse): StudyNote {
        val note = if (course == c.id && point.isNotEmpty() && c.points.none { it.id == point })
            copy(point = "") else this
        if (sourceCourse != c.id) return note
        val exists = planIndex()?.let { c.planning.getOrNull(it)?.learner == false }
            ?: c.points.any { p -> p.lines.any { it.id == message && !it.learner } }
        return if (exists) note else note.detach()
    }

    fun planIndex() = message.takeIf { it.startsWith("plan-") }?.removePrefix("plan-")?.toIntOrNull()

    fun afterDeletion(courseId: String, purge: Boolean): StudyNote? {
        if (course == courseId && purge) return null
        val note = if (course == courseId) copy(course = "", point = "") else this
        return if (sourceCourse == courseId) note.detach() else note
    }

    companion object {
        fun decode(raw: String) = JSONObject(raw).run {
            StudyNote(
                getString("id"), optString("course"), optString("point"), optString("origin"),
                optString("title"), optString("body"), optString("image"),
                optString("quote"), optString("markdown"), optString("style", "plain"),
                optString("sourceCourse"), optString("session"), optString("message"),
                optInt("start"), optString("prefix"), optString("suffix"), optLong("created"), optLong("updated")
            )
        }
    }
}

internal fun noteFolder(c: MasteryCourse?, p: StudyPoint?) = when {
    c == null -> "独立笔记"
    p == null -> "${c.title} / 无 KP 对应的笔记"
    else -> "${c.title} / ${p.module} / ${p.name}"
}

internal fun File.saveJson(data: String) {
    val dir = requireNotNull(parentFile)
    check(dir.isDirectory || dir.mkdirs()) { "无法创建存储目录。" }
    val stage = File(dir, "$nameWithoutExtension.tmp")
    FileOutputStream(stage).use {
        it.write(data.toByteArray())
        it.fd.sync()
    }
    Files.move(stage.toPath(), toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
}

internal class StudyNoteStore(private val dir: File) {
    private fun file(id: String): File {
        require(UUID.fromString(id).toString() == id)
        return File(dir, "$id.json")
    }

    @Synchronized
    fun save(note: StudyNote) {
        require(note.complete && note.quote.length <= 40000 && note.body.length <= 200000 &&
            note.title.length <= 256 && note.image.length <= 4500000) { "请检查笔记内容与长度。" }
        file(note.id).saveJson(note.encode())
    }

    @Synchronized
    fun remove(id: String) {
        Files.deleteIfExists(file(id).toPath())
    }

    private fun files(): List<File> {
        if (!dir.exists()) return emptyList()
        return checkNotNull(dir.listFiles()) { "无法读取笔记目录。" }.filter { it.extension == "json" }
    }

    private fun read(f: File) = StudyNote.decode(f.readText()).also { require(f == file(it.id)) }

    @Synchronized
    fun load(courses: List<MasteryCourse>, warn: (String) -> Unit): List<StudyNote> {
        val byId = courses.associateBy { it.id }
        return files().mapNotNull { f ->
            try {
                val n = read(f)
                // An unreadable course might be recoverable. Only a confirmed deletion detaches it.
                val bound = listOfNotNull(byId[n.course], byId[n.sourceCourse]).distinctBy { it.id }
                    .fold(n) { note, c -> note.reconcile(c) }
                if (bound != n) runCatching { save(bound) }.onFailure { warn("未能更新笔记位置。") }
                bound
            } catch (_: Exception) {
                warn("有笔记无法读取，已保留原文件。")
                null
            }
        }.sortedByDescending { it.updated }
    }

    @Synchronized
    fun deleteCourse(course: String, purge: Boolean) {
        var incomplete = false
        files().forEach { f ->
            try {
                val old = read(f)
                val next = old.afterDeletion(course, purge)
                if (next == null) remove(old.id) else if (next != old) save(next)
            } catch (_: Exception) {
                // Never delete an unreadable record. Continue with all other notes.
                incomplete = true
            }
        }
        check(!incomplete) { "部分笔记的归属无法核实，已保留原文件。" }
    }
}
