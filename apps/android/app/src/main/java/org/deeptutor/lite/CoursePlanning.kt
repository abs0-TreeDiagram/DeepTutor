package org.deeptutor.lite

import org.json.JSONArray
import org.json.JSONObject

internal data class PlanMessage(
    val text: String,
    val learner: Boolean = false,
    val choices: List<String> = emptyList(),
    val sources: List<PageLink> = emptyList()
) {
    fun toJson() = JSONObject().put("text", text).put("learner", learner)
        .put("choices", JSONArray(choices)).put("sources", JSONArray(sources.map {
            JSONObject().put("book", it.bookId).put("title", it.title).put("page", it.page)
        }))
}

internal fun planMessage(o: JSONObject): PlanMessage {
    val refs = o.getJSONArray("sources")
    return PlanMessage(o.getString("text"), o.getBoolean("learner"), o.getJSONArray("choices").strings(),
        List(refs.length()) { i ->
            val ref = refs.getJSONObject(i)
            PageLink(ref.getString("title"), ref.getInt("page"), ref.getString("book"))
        })
}

// A preview only stores the shape. Never take evidence, grades or due dates from an old preview.
internal data class PlanItem(
    val id: String, val module: String, val name: String, val type: StudyType, val capacity: Int
) {
    constructor(p: StudyPoint) : this(p.id, p.module, p.name, p.type, p.capacity)

    fun resolve(existing: StudyPoint?) = existing?.copy(module = module, name = name, type = type, capacity = capacity)
        ?: StudyPoint(name, module, type, capacity, id)

    fun toJson() = JSONObject().put("id", id).put("module", module).put("name", name)
        .put("type", type.name).put("capacity", capacity)
}

internal data class PlanRevision(val items: List<PlanItem>, val brief: String) {
    fun toJson() = JSONObject().put("brief", brief).put("items", JSONArray(items.map { it.toJson() }))
}

internal fun planRevision(o: JSONObject): PlanRevision {
    val rows = o.getJSONArray("items")
    return PlanRevision(List(rows.length()) { i ->
        val item = rows.getJSONObject(i)
        PlanItem(item.getString("id"), item.getString("module"), item.getString("name"),
            StudyType.valueOf(item.getString("type")), item.getInt("capacity"))
    }, o.getString("brief"))
}

internal fun MasteryCourse.workingPoints(): List<StudyPoint> {
    val proposed = revision ?: return points
    val old = points.associateBy { it.id }
    return proposed.items.map { it.resolve(old[it.id]) }
}

internal fun MasteryCourse.acceptOutline(): MasteryCourse {
    require(!archived && (!confirmed || revision != null)) { "当前没有可确认的大纲。" }
    val proposed = workingPoints()
    OutlineChanges.verify(points, proposed)
    return copy(points = proposed, brief = revision?.brief ?: brief, confirmed = true, revision = null,
        current = current.takeIf { target -> proposed.any { it.id == target } }.orEmpty())
}

internal fun MasteryCourse.planReply(
    raw: String, input: String, direct: Boolean, sources: List<PageLink>
): MasteryCourse {
    require(!archived)
    val response = TutorOutput.json(raw)
    val rows = if (response.isNull("points")) null else response.getJSONArray("points")
    val proposal = rows?.takeIf { it.length() > 0 }?.let { OutlineChanges.parse(it, workingPoints(), points) }
    require(!direct || proposal != null) { "导师没有给出完整大纲，请重试。" }
    val text = (response.opt("message") as? String)?.trim().orEmpty()
    require(text.isNotEmpty() || proposal != null) { "未收到可用的商议内容，请重试。" }
    val options = if (proposal != null) emptyList() else response.optJSONArray("choices")?.strings()
        .orEmpty().map { it.trim() }.filter { it.length in 1..80 }.distinct().take(4)
    val savedBrief = revision?.brief ?: brief
    val summary = (response.opt("brief") as? String)?.trim()?.take(2000)?.ifBlank { null } ?: savedBrief
    val messages = buildList {
        addAll(planning)
        if (input.isNotBlank()) add(PlanMessage(input, learner = true))
        add(PlanMessage(text.ifBlank { "请核对大纲，告诉我还想调整哪些内容。" },
            choices = options, sources = sources))
    }
    if (!confirmed) return copy(points = proposal ?: points, planning = messages, brief = summary)
    val shape = (proposal ?: workingPoints()).map(::PlanItem)
    val pending = if (shape == points.map(::PlanItem) && summary == brief) null else PlanRevision(shape, summary)
    return copy(planning = messages, revision = pending)
}

internal fun MasteryCourse.planningContext(): String = buildString {
    appendLine("课程 $title")
    appendLine("建课时的目标与背景\n$goal")
    appendLine("本课程已说明的要求\n${revision?.brief ?: brief}")
    appendLine(if (revision != null) "当前正在讨论未应用的修订。" else if (confirmed) "正在修订已确认的课程。" else "大纲尚未确认。")
    appendLine("最近的商议记录（以最新要求及下方大纲为准）")
    appendLine(planning.takeLast(16).joinToString("\n") {
        (if (it.learner) "学习者 " else "导师 ") + it.text + it.choices.joinToString("、")
    }.takeLast(9000))
    appendLine("当前完整大纲")
    val draft = workingPoints()
    appendLine(JSONArray(draft.mapIndexed { index, point ->
        JSONObject().put("ref", index + 1).put("module", point.module).put("name", point.name)
            .put("type", point.type.name.lowercase()).put("capacity", point.capacity)
            .put("protected", point.lines.isNotEmpty() || point.waiting)
            .put("passed", point.progress.passed)
    }))
}

internal fun MasteryCourse.changeSummary(): List<String> {
    val preview = revision ?: return emptyList()
    val edits = OutlineChanges.describe(points, workingPoints())
    return if (preview.brief != brief) listOf("课程要求将更新为「${preview.brief}」。") + edits else edits
}
