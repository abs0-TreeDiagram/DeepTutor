package org.deeptutor.lite

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

private fun <T> JSONArray.objects(read: (JSONObject) -> T) = (0 until length()).map { read(getJSONObject(it)) }
internal fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }

internal object MasteryJson {
    private fun encode(line: StudyLine): JSONObject = JSONObject().apply {
        put("id", line.id)
        put("at", line.at)
        if (line.text.isNotEmpty()) put("text", line.text)
        if (line.learner) put("learner", true)
        if (line.sources.isNotEmpty()) put("sources", JSONArray(line.sources.map {
            JSONObject().put("title", it.title).put("page", it.page).put("bookId", it.bookId)
        }))
        line.quiz?.let {
            put("quiz", JSONObject().put("id", it.id).put("prompt", it.prompt)
                .put("options", JSONArray(it.options)).put("key", it.key).put("explanation", it.explanation))
        }
        if (line.skipped) put("skipped", true)
        if (line.voided) put("voided", true)
        if (line.capacity > 0) put("capacity", line.capacity)
        if (line.simulated > 0) put("simulated", line.simulated)
        if (line.credit != null) put("answer", line.answer).put("credit", line.credit)
    }

    private fun decodeLine(o: JSONObject, originalBook: String) = StudyLine(
        id = o.getString("id"), at = o.getLong("at"), text = o.optString("text"),
        learner = o.optBoolean("learner"), skipped = o.optBoolean("skipped"), voided = o.optBoolean("voided"),
        answer = o.optString("answer"), credit = if (o.has("credit")) o.getDouble("credit") else null,
        capacity = o.optInt("capacity"), simulated = o.optInt("simulated"),
        sources = o.optJSONArray("sources")?.objects {
            PageLink(it.getString("title"), it.getInt("page"), it.optString("bookId", originalBook))
        }.orEmpty(),
        quiz = o.optJSONObject("quiz")?.let {
            StudyQuestion(it.getString("prompt"), it.getJSONArray("options").strings(),
                it.getString("key"), it.getString("explanation"), it.getString("id"))
        }
    )

    fun encode(c: MasteryCourse): String = JSONObject().apply {
        put("schema", 1)
        put("id", c.id)
        put("title", c.title)
        put("goal", c.goal)
        put("book", c.bookId)
        if (c.additionalBookIds.isNotEmpty()) put("additionalBooks", JSONArray(c.additionalBookIds))
        put("archived", c.archived)
        put("confirmed", c.confirmed)
        put("updated", c.updated)
        put("current", c.current)
        put("useImage", c.useImage)
        put("brief", c.brief)
        put("planning", JSONArray(c.planning.map { it.toJson() }))
        c.revision?.let { put("revision", it.toJson()) }
        put("points", JSONArray(c.points.map { point ->
            JSONObject().apply {
                put("id", point.id)
                put("name", point.name)
                put("module", point.module)
                put("type", point.type.name)
                put("capacity", point.capacity)
                put("waiting", point.waiting)
                put("deferred", point.deferred)
                put("lines", JSONArray(point.lines.map { encode(it) }))
            }
        }))
    }.toString()

    fun decode(raw: String): MasteryCourse {
        val o = JSONObject(raw)
        require(o.getInt("schema") == 1) { "请升级应用以打开这门课程。" }
        val originalBook = o.getString("book")
        return MasteryCourse(
            title = o.getString("title"), goal = o.getString("goal"), bookId = originalBook,
            additionalBookIds = o.optJSONArray("additionalBooks")?.strings().orEmpty(),
            id = o.getString("id"), confirmed = o.getBoolean("confirmed"), archived = o.getBoolean("archived"),
            updated = o.getLong("updated"), current = o.optString("current"), useImage = o.optBoolean("useImage", true),
            brief = o.optString("brief"), planning = o.optJSONArray("planning")?.objects(::planMessage).orEmpty(),
            revision = o.optJSONObject("revision")?.let(::planRevision),
            points = o.getJSONArray("points").objects {
                StudyPoint(
                    name = it.getString("name"), module = it.getString("module"),
                    type = StudyType.valueOf(it.getString("type")), capacity = it.getInt("capacity"),
                    id = it.getString("id"), lines = it.getJSONArray("lines").objects { line -> decodeLine(line, originalBook) },
                    waiting = it.getBoolean("waiting"), deferred = it.optBoolean("deferred")
                ).also { point ->
                    require(point.lines.count { line -> line.unanswered } <= 1)
                    point.progress // Validate during load rather than during composition.
                }
            }
        )
    }
}

internal class MasteryStore(private val directory: File) {
    val notes = StudyNoteStore(File(directory, "notes"))
    val side = SideFiles(File(directory, "side"))

    private fun finishDeletion(marker: File) {
        val id = marker.nameWithoutExtension
        require(id == UUID.fromString(id).toString())
        notes.deleteCourse(id, marker.extension == "purge")
        side.deleteOwner(id)
        Files.delete(marker.toPath())
    }

    @Synchronized
    fun delete(id: String, purge: Boolean): Boolean {
        require(id == UUID.fromString(id).toString())
        val marker = File(directory, id + if (purge) ".purge" else ".deleted")
        Files.move(File(directory, "$id.json").toPath(), marker.toPath(), StandardCopyOption.ATOMIC_MOVE)
        // Once renamed, the course must disappear from the live list too.
        // Otherwise reopening it could recreate its file before recovery.
        return runCatching { finishDeletion(marker) }.isSuccess
    }

    @Synchronized
    fun load(warn: (String) -> Unit): List<MasteryCourse> {
        // A crash between the rename and the last note update is safe to replay.
        directory.listFiles().orEmpty().filter { it.extension in setOf("purge", "deleted") }.forEach {
            runCatching { finishDeletion(it) }.onFailure { warn("课程删除尚未完成，请检查存储空间后重启。") }
        }
        return directory.listFiles().orEmpty().filter { it.extension == "json" }
            .mapNotNull { file ->
                try {
                    MasteryJson.decode(file.readText()).also { require(file.nameWithoutExtension == it.id) }
                } catch (_: Exception) {
                    warn("部分课程无法读取，已保留原文件。")
                    null
                }
            }.sortedByDescending { it.updated }
    }

    @Synchronized
    fun save(c: MasteryCourse) {
        require(c.id == UUID.fromString(c.id).toString())
        File(directory, c.id + ".json").saveJson(MasteryJson.encode(c))
    }
}
