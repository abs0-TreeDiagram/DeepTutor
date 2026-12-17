package org.deeptutor.lite

import java.util.Locale
import java.util.UUID
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.roundToLong

internal fun masteryId() = UUID.randomUUID().toString()

internal enum class StudyType(val label: String) {
    MEMORY("记忆"), PROCEDURE("操作")
}

internal data class MasteryCourse(
    val title: String,
    val goal: String,
    val bookId: String,
    val points: List<StudyPoint>,
    val id: String = masteryId(),
    val confirmed: Boolean = false,
    val archived: Boolean = false,
    val updated: Long = System.currentTimeMillis(),
    val current: String = "",
    val useImage: Boolean = true,
    val planning: List<PlanMessage> = emptyList(),
    val brief: String = "",
    val revision: PlanRevision? = null,
    val additionalBookIds: List<String> = emptyList()
) {
    // Keep the original first book for older course files and single-book links.
    val bookIds get() = (listOf(bookId) + additionalBookIds).filter { it.isNotBlank() }.distinct()

    fun withBooks(ids: List<String>): MasteryCourse {
        val selected = ids.filter { it.isNotBlank() }.distinct()
        return copy(bookId = selected.firstOrNull().orEmpty(), additionalBookIds = selected.drop(1))
    }

    fun due(now: Long): List<StudyPoint> =
        if (archived || !confirmed) emptyList()
        else points.filter { it.progress.passed && (it.progress.next ?: Long.MAX_VALUE) <= now }
            .sortedBy { it.progress.next }

    fun reviews(now: Long): List<StudyPoint> =
        if (archived || !confirmed) emptyList()
        else due(now) + points.filter { it.progress.passed && (it.progress.next ?: Long.MAX_VALUE) > now }

    fun nextStudy(): StudyPoint? {
        if (archived || !confirmed) return null
        return points.filterNot { it.progress.passed }
            .minWithOrNull(compareBy<StudyPoint>({ it.deferred }, { it.pending == null }, { it.id != current }))
    }

    fun withPoint(point: StudyPoint): MasteryCourse {
        require(!archived && points.any { it.id == point.id }) { "课程已归档或当前知识点已失效。" }
        return copy(points = points.map { if (it.id == point.id) point else it })
    }

    fun following(id: String): StudyPoint? {
        if (archived || !confirmed) return null
        val rest = points.indexOfFirst { it.id == id } + 1
        return (points.drop(rest) + points.take(rest)).filter { !it.progress.passed && it.id != id }
            .minByOrNull { it.deferred }
    }
}

internal data class PageLink(val title: String, val page: Int, val bookId: String = "")

internal data class StudyQuestion(
    val prompt: String,
    val options: List<String>,
    val key: String,
    val explanation: String,
    val id: String = masteryId()
) {
    init {
        require(prompt.isNotBlank() && key.isNotBlank() && explanation.isNotBlank()) { "题目信息不完整。" }
        if (options.isNotEmpty()) {
            require(options.size in 2..6 && options.none { it.isBlank() } &&
                options.distinct().size == options.size && key in choices) { "单选题的选项或答案无效。" }
        }
    }

    val choices: List<String> get() = options.indices.map { ('A' + it).toString() }
    val reference: String get() = if (options.isEmpty()) key else key + " · " + options[choices.indexOf(key)]
}

// A question and its eventual answer share one entry. Discussion following it
// never changes the answer status. Simulated credits have their own event.
internal data class StudyLine(
    val text: String = "",
    val learner: Boolean = false,
    val sources: List<PageLink> = emptyList(),
    val quiz: StudyQuestion? = null,
    val answer: String = "",
    val credit: Double? = null,
    val capacity: Int = 0,
    val simulated: Int = 0,
    val skipped: Boolean = false,
    val at: Long = System.currentTimeMillis(),
    val id: String = masteryId(),
    val voided: Boolean = false
) {
    val unanswered get() = quiz != null && credit == null && !skipped && !voided
}

internal data class StudyPoint(
    val name: String,
    val module: String,
    val type: StudyType,
    val capacity: Int,
    val id: String = masteryId(),
    val lines: List<StudyLine> = emptyList(),
    val waiting: Boolean = false,
    val deferred: Boolean = false
) {
    init {
        require(capacity in 1..5) { "预计题量应在 1 至 5 之间。" }
        require(name.isNotBlank()) { "知识点名称不能为空。" }
    }

    val progress: StudyProgress by lazy { StudyMath.replay(type, lines) }
    val pending: StudyQuestion? get() = lines.lastOrNull { it.unanswered }?.quiz
    val claimed: Boolean get() = lines.any { it.simulated > 0 }

    fun present(q: StudyQuestion, refs: List<PageLink> = emptyList()): StudyPoint {
        require(pending == null && lines.none { it.quiz?.id == q.id }) { "请先完成当前题目。" }
        return copy(lines = lines + StudyLine(quiz = q, sources = refs), waiting = false, deferred = false)
    }

    fun grade(qid: String, answer: String, score: Double, now: Long): StudyPoint {
        val q = pending ?: return this
        if (q.id != qid) return this
        require(answer.isNotBlank() && score in listOf(0.0, 0.5, 1.0))
        if (q.options.isNotEmpty()) require(answer in q.choices && score == if (answer == q.key) 1.0 else 0.0)
        val answered = lines.map { line ->
            if (line.quiz?.id != qid) line else line.copy(
                answer = answer, credit = score, capacity = capacity, at = now
            )
        }
        return copy(lines = answered, waiting = score < 1.0, deferred = false)
    }

    fun skip(qid: String): StudyPoint =
        if (pending?.id != qid) this
        else copy(lines = lines.map { if (it.quiz?.id == qid) it.copy(skipped = true) else it })

    fun defer(): StudyPoint {
        if (progress.passed) return this
        val closed = pending?.let { skip(it.id) } ?: this
        return closed.copy(deferred = true)
    }

    fun voidQuestion(qid: String): StudyPoint {
        val index = lines.indexOfFirst { it.quiz?.id == qid && !it.voided && !it.skipped }
        if (index < 0) return this
        val revised = lines.toMutableList()
        revised[index] = lines[index].copy(voided = true)
        val latest = revised.indexOfLast { !it.voided && (it.quiz != null || it.simulated > 0) }
        // A later question may already have been discussed. Keep that choice intact.
        val wait = if (latest > index) waiting else (revised.getOrNull(latest)?.credit ?: 1.0) < 1.0
        return copy(lines = revised, waiting = wait)
    }

    fun confirm(now: Long): StudyPoint {
        if (progress.passed) return this
        val count = StudyMath.correctToPass(progress.credits, capacity)
        val previous = pending?.let { skip(it.id).lines } ?: lines
        return copy(
            lines = previous + StudyLine(simulated = count, capacity = capacity, at = now),
            waiting = false, deferred = false
        )
    }

    fun undoConfirmation(): StudyPoint = copy(lines = lines.filterNot { it.simulated > 0 })
}

internal data class StudyProgress(
    val credits: List<Double>,
    val score: Double,
    val passed: Boolean,
    val attempts: Int,
    val next: Long?
)

// Match learning/mastery.py and the default retention strategy in scheduler.py.
// Replaying the ordered event log keeps undo and restart deterministic.
internal object StudyMath {
    const val THRESHOLD = 0.9
    private const val DAY = 86_400_000.0
    private val weights = listOf(0.5, 0.7, 0.85, 0.95, 1.0)
    private val decay = -ln(0.9)

    fun mastery(credits: List<Double>, capacity: Int): Double {
        require(capacity in 1..5)
        val recent = credits.takeLast(capacity)
        if (recent.isEmpty()) return 0.0
        val w = weights.takeLast(recent.size)
        val average = recent.indices.sumOf { recent[it] * w[it] } / w.sum()
        return minOf(average, recent.size.toDouble() / capacity)
    }

    fun correctToPass(credits: List<Double>, capacity: Int): Int {
        val recent = credits.takeLast(capacity).toMutableList()
        return (1..capacity).first {
            recent.add(1.0)
            mastery(recent, capacity) >= THRESHOLD
        }
    }

    fun format(score: Double): String = String.format(Locale.ROOT, "%.3f", score)
        .trimEnd('0').let { if (it.endsWith('.')) it + "0" else it }

    fun replay(type: StudyType, lines: List<StudyLine>): StudyProgress {
        val credits = mutableListOf<Double>()
        var attempts = 0
        var score = 0.0
        var passed = false
        var last: Long? = null
        var next: Long? = null
        var stability = if (type == StudyType.MEMORY) 0.5 else 3.0 / decay
        var difficulty = if (type == StudyType.MEMORY) 0.3 else 0.5
        var consecutive = 0

        for (line in lines) {
            if (line.voided || (line.credit == null && line.simulated == 0)) continue
            if (line.credit != null) attempts++
            val quality = line.credit ?: 1.0
            // Voiding earlier answers can change the number of credits needed at
            // the original confirmation. Keep the recorded event and its timestamp.
            if (line.simulated > 0 && passed) continue
            val count = if (line.simulated > 0) correctToPass(credits, line.capacity) else 1
            repeat(count) {
                credits.add(quality)
                score = mastery(credits, line.capacity)
                passed = passed || score >= THRESHOLD

                val previous = last
                val now = maxOf(line.at, previous ?: line.at)
                val elapsed = (now - (previous ?: now)) / DAY
                last = now
                val base = (stability * decay).coerceAtLeast(1e-6)
                if (previous != null && elapsed < minOf(0.25, base * 0.5) && quality >= 0.5) {
                    return@repeat
                }

                val recall = exp(-elapsed / stability)
                difficulty = (difficulty + 0.12 * (1.0 - quality - difficulty) +
                    0.08 * (recall - quality)).coerceIn(0.05, 0.95)
                if (quality < 0.5) {
                    consecutive = 0
                    stability = maxOf(0.05, stability * (0.55 - 0.25 * recall) * (1.0 - 0.25 * difficulty))
                } else {
                    consecutive++
                    val effort = 1.0 + (1.0 - recall) * 1.5
                    val bonus = 1.0 + minOf(elapsed / stability, 4.0) * 0.15
                    var growth = 1.0 + ((quality - 0.5) / 0.5) * (1.35 - 0.6 * difficulty) * effort * bonus
                    if (quality >= 0.8 && consecutive >= 2) growth *= 1.15
                    stability = maxOf(0.5, stability * growth)
                    if (consecutive >= 2) consecutive = 0
                }
                val interval = (stability * decay).coerceAtLeast(1e-6)
                val days = if (quality < 0.5) minOf(interval, maxOf(interval * 0.5, 0.1)) else interval
                next = now + (days * DAY).roundToLong()
            }
        }
        return StudyProgress(credits, score, passed, attempts, if (passed) next else null)
    }
}
