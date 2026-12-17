package org.deeptutor.lite

import org.json.JSONArray
import org.json.JSONObject

internal object OutlineChanges {
    private fun JSONObject.text(key: String, label: String): String? {
        if (!has(key)) return null
        val value = opt(key) as? String
        require(!value.isNullOrBlank()) { "${label}应为非空文字。" }
        return value.trim()
    }

    private fun JSONObject.integer(key: String, range: IntRange, message: String): Int? {
        if (!has(key)) return null
        val value = opt(key)
        require(value is Number && value.toDouble() == value.toInt().toDouble() && value.toInt() in range) { message }
        return value.toInt()
    }

    // References are one-based positions in the latest draft, never in an earlier version.
    fun parse(rows: JSONArray, base: List<StudyPoint>, original: List<StudyPoint>): List<StudyPoint> {
        require(rows.length() in 1..80) { "请将课程划分为 1 至 80 个知识点。" }
        val byName = base.groupBy { it.name }
        val result = (0 until rows.length()).map { index ->
            val row = requireNotNull(rows.optJSONObject(index)) { "第 ${index + 1} 个知识点格式有误。" }
            val ref = row.integer("ref", 1..base.size, "知识点编号无效，请按当前大纲重新修订。")
            val name = row.text("name", "知识点名称")
            val old = if (ref != null) base[ref - 1] else byName[name]?.let {
                require(it.size == 1) { "有多个知识点名为「$name」，请用编号区分。" }
                it.single()
            }
            val title = requireNotNull(name ?: old?.name) { "新增知识点需要名称。" }
            val module = row.text("module", "模块名称") ?: old?.module ?: "课程内容"
            val type = when (row.text("type", "考核类型")?.lowercase()) {
                null -> old?.type ?: StudyType.MEMORY
                "memory" -> StudyType.MEMORY
                "procedure" -> StudyType.PROCEDURE
                else -> throw IllegalArgumentException("「$title」的考核类型应为记忆型或操作型。")
            }
            val capacity = row.integer("capacity", 1..5, "「$title」的题量应为 1 至 5 的整数。")
                ?: old?.capacity ?: 3
            old?.copy(name = title, module = module, type = type, capacity = capacity)
                ?: StudyPoint(title, module, type, capacity)
        }
        verify(original, result)
        return result
    }

    private fun StudyPoint.hasRecord() = waiting || lines.isNotEmpty()

    fun verify(original: List<StudyPoint>, proposed: List<StudyPoint>) {
        require(proposed.size in 1..80) { "请将课程划分为 1 至 80 个知识点。" }
        val byId = proposed.associateBy { it.id }
        require(byId.size == proposed.size) { "大纲重复引用了同一个知识点，请检查编号。" }
        require(proposed.all { it.id.isNotBlank() && it.module.isNotBlank() }) { "知识点缺少编号或所属模块。" }
        val recorded = original.filter { it.hasRecord() }
        for (old in recorded) {
            val next = byId[old.id]
            require(next != null && next == old.copy(module = next.module, capacity = next.capacity)) {
                "「${old.name}」已有学习记录，只能调整模块、顺序和题量。请保留原知识点。"
            }
        }
        require(proposed.count { it.hasRecord() } == recorded.size) { "修订大纲时不能新增学习记录。" }
    }

    fun describe(before: List<StudyPoint>, after: List<StudyPoint>): List<String> = buildList {
        val previous = before.associateBy { it.id }
        val retained = after.map { it.id }.toSet()
        for (point in before) {
            if (point.id !in retained) add("从「${point.module}」移除「${point.name}」。")
        }

        // Keep the longest subsequence in the old order. Insertions and deletions
        // then produce no spurious moves, and shifting a block reports only real moves.
        val rank = before.mapIndexed { index, p -> p.id to index }.toMap()
        val chains = mutableListOf<List<String>>()
        for (p in after) {
            if (p.id !in previous) continue
            val prefix = chains.filter { rank.getValue(it.last()) < rank.getValue(p.id) }.maxByOrNull { it.size }
            chains.add(prefix.orEmpty() + p.id)
        }
        val stable = chains.maxByOrNull { it.size }.orEmpty().toSet()
        for ((index, point) in after.withIndex()) {
            val old = previous[point.id]
            if (old == null) {
                add("在「${point.module}」新增「${point.name}」，采用${point.type.label}型考核，预计 ${point.capacity} 题。")
                continue
            }
            val edits = mutableListOf<String>()
            if (point.name != old.name) edits.add("改名为「${point.name}」")
            if (point.module != old.module) edits.add("从「${old.module}」移至「${point.module}」")
            if (point.id !in stable) edits.add("调至第 ${index + 1} 位")
            if (point.type != old.type) edits.add("从${old.type.label}型改为${point.type.label}型")
            if (point.capacity != old.capacity) edits.add("题量从 ${old.capacity} 题改为 ${point.capacity} 题")
            if (edits.isNotEmpty()) add("「${old.name}」${edits.joinToString("，")}。")
        }
    }
}
