package org.deeptutor.lite

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONException

internal interface MasteryHost {
    val scope: CoroutineScope
    val books: List<Book>
    fun openPage(id: String, page: Int)
    fun notifyReady(text: String)
    fun forgetSide(owner: String, keep: Set<String>? = null) {}
}

// One instance per app ViewModel. A detached tab can finish its current model
// request. Every mutation is serialized with the corresponding disk write.
internal class MasterySession(
    private val services: MasteryHost, private val store: MasteryStore, private val tutor: MasteryTutor
) {
    constructor(app: TutorServices) : this(
        object : MasteryHost {
            override val scope get() = app.scope
            override val books get() = app.books
            override fun openPage(id: String, page: Int) = app.openPage(id, page)
            override fun notifyReady(text: String) = app.notifyReady(text)
            override fun forgetSide(owner: String, keep: Set<String>?) = app.side.forget(owner, keep)
        },
        MasteryStore(File(app.context.filesDir, "mastery")),
        MasteryTutor(app)
    )
    var courses by mutableStateOf<List<MasteryCourse>>(emptyList())
        private set
    val books get() = services.books
    var archived by mutableStateOf(false)
    var courseId by mutableStateOf("")
        private set
    var pointId by mutableStateOf("")
        private set
    var creating by mutableStateOf(false)
        private set
    var title by mutableStateOf("")
    var goal by mutableStateOf("")
    var selectedBookIds by mutableStateOf<List<String>>(emptyList())
    var revising by mutableStateOf(false)
        private set
    var reviewing by mutableStateOf(false)
        private set
    private var returnPoint = ""
    private val planDrafts = mutableStateMapOf<String, String>()
    var planInput: String
        get() = planDrafts[courseId].orEmpty()
        set(value) {
            if (value.isEmpty()) planDrafts.remove(courseId) else planDrafts[courseId] = value.take(4000)
        }
    // Keep unsent text separate for each objective while switching courses,
    // detaching the tab or rotating the tablet. Drafts never enter grading.
    private val questions = mutableStateMapOf<String, String>()
    private val sketches = mutableStateMapOf<String, ByteArray>()
    val answers = mutableStateMapOf<String, String>()
    var ask: String
        get() = questions[pointId].orEmpty()
        set(value) {
            if (value.isEmpty()) questions.remove(pointId) else questions[pointId] = value
        }
    // Keep the submitted question visible without putting it in the saved
    // transcript before its reply commits. A new draft can be typed immediately.
    private data class Submission(val course: String, val point: String, val text: String)
    private var sending by mutableStateOf<Submission?>(null)
    val pendingText get() = sending?.takeIf { it.course == courseId && it.point == pointId }?.text

    private fun restoreSubmission() {
        val sent = sending ?: return
        if (sent.text.isBlank()) return
        val drafts = if (sent.point.isEmpty()) planDrafts else questions
        val key = sent.point.ifEmpty { sent.course }
        if (drafts[key].isNullOrEmpty()) drafts[key] = sent.text
        else if (drafts[key] != sent.text) {
            error = listOf(error, "上次未发送成功的问题", sent.text).filter { it.isNotBlank() }.joinToString("\n")
        }
    }
    var confirming by mutableStateOf(false)
    var error by mutableStateOf("")
    var status by mutableStateOf("")
        private set
    var startedAt: Long = 0
        private set
    var mayCancel by mutableStateOf(false)
        private set
    private var job: Job? = null
    val busy get() = status.isNotEmpty()
    val notebook = StudyNotebook(this, services.scope, store.notes)
    var deleting by mutableStateOf(false)
        private set
    val course get() = courses.find { it.id == courseId }
    val point get() = course?.points?.find { it.id == pointId }
    val hasSketch get() = pointId in sketches
    val sketchTarget get() = point?.id?.takeIf { course?.archived == false }

    fun attachSketch(target: String, image: ByteArray): Boolean {
        if (target != sketchTarget) return false
        sketches[target] = image
        return true
    }

    fun clearSketch() { sketches.remove(pointId) }

    init {
        run("正在载入课程") {
            var warning = ""
            courses = withContext(Dispatchers.IO) { store.load { warning = it } }
            notebook.load { warning = it }
            error = warning
        }
    }

    private fun run(label: String, cancellable: Boolean = false, action: suspend () -> Unit) {
        if (busy) return
        startedAt = System.nanoTime()
        status = label
        mayCancel = cancellable
        error = ""
        val task = services.scope.launch(start = CoroutineStart.LAZY) {
            try {
                action()
            } catch (e: CancellationException) {
                restoreSubmission()
                throw e
            } catch (e: JSONException) {
                error = "导师返回的格式不完整，请重试。"
                restoreSubmission()
            } catch (e: Exception) {
                error = e.message?.take(230) ?: "操作未完成，请重试。"
                restoreSubmission()
            } finally {
                sending = null
                status = ""
                mayCancel = false
                job = null
            }
        }
        job = task
        task.start()
    }

    fun cancel() {
        if (mayCancel) job?.cancel()
    }

    private suspend fun commit(c: MasteryCourse): MasteryCourse {
        kotlin.coroutines.coroutineContext.ensureActive()
        val record = courses.find { it.id == c.id }
        check(record == null || c.updated == record.updated) { "课程已更新，请重试。" }
        mayCancel = false
        val updated = c.copy(updated = maxOf(System.currentTimeMillis(), c.updated + 1))
        withContext(NonCancellable) {
            withContext(Dispatchers.IO) { store.save(updated) }
            val pending = point?.pending
            if (pending != null && updated.points.find { it.id == pointId }?.pending?.id != pending.id) {
                answers.remove(pending.id)
            }
            courses = listOf(updated) + courses.filterNot { it.id == c.id }
            if (record != null && record.points.map { it.id } != updated.points.map { it.id }) {
                val keep = updated.points.map { it.id }.toSet()
                if (record.points.any { it.id !in keep }) {
                    services.forgetSide(c.id, keep)
                    runCatching { withContext(Dispatchers.IO) { store.side.deleteOwner(c.id, keep) } }
                        .onFailure { error = "大纲已保存，部分已移除知识点的侧边对话未能清理。" }
                }
                notebook.reconcile(updated)
            }
        }
        return updated
    }

    fun edit(next: MasteryCourse) {
        val c = course ?: return
        if (c.archived || next.archived || next.id != courseId || next.confirmed != c.confirmed) return
        run("正在保存") {
            if (next.points != c.points) {
                check(c.revision == null) { "请先在商议页处理待确认的修订。" }
                OutlineChanges.verify(c.points, next.points)
            }
            commit(next)
        }
    }

    fun open(c: MasteryCourse) {
        if (busy) return
        notebook.focus = null
        error = ""
        revising = false
        reviewing = false
        returnPoint = ""
        courseId = c.id
        pointId = ""
    }

    fun study(p: StudyPoint) {
        if (busy || revising || p.id == pointId) return
        val c = course ?: return
        if (!c.confirmed || p !in c.points) return
        notebook.focus = null
        error = ""
        confirming = false
        reviewing = p.progress.passed
        pointId = p.id
        if (!c.archived && c.current != p.id) edit(c.copy(current = p.id))
    }

    fun startNext(next: StudyPoint, action: StudyAction) {
        val c = course ?: return
        val p = point ?: return
        if (busy || c.archived || reviewing || !p.progress.passed || p.waiting || p.pending != null) return
        if (action !in listOf(StudyAction.TEACH, StudyAction.QUIZ)) return
        if (next.lines.isNotEmpty() || c.following(p.id) != next) return
        run(action.status) { move(c, StudyDestination(next, action)) }
    }

    private suspend fun move(c: MasteryCourse, destination: StudyDestination) {
        val target = destination.point
        val saved = if (c.current != target.id) commit(c.copy(current = target.id)) else c
        pointId = target.id
        reviewing = target.progress.passed
        confirming = false
        if (destination.action != null && target.pending == null) {
            status = destination.action.status
            startedAt = System.nanoTime()
            mayCancel = true
            request(saved, target, destination.action, "")
        }
    }

    fun back() {
        if (busy) return
        notebook.focus = null
        error = ""
        confirming = false
        when {
            creating -> creating = false
            revising -> leavePlanning()
            pointId.isNotEmpty() -> pointId = ""
            else -> {
                courseId = ""
                reviewing = false
            }
        }
    }

    fun begin() {
        if (busy) return
        creating = true
        selectedBookIds = selectedBookIds.filter { id -> books.any { it.id == id } }
    }

    fun create(manual: Boolean, direct: Boolean = false) {
        val name = title.trim()
        if (name.isEmpty() || !creating || busy) return
        val request = goal.trim()
        val sources = selectedBookIds
        run("正在创建课程") {
            val points = if (manual) listOf(StudyPoint(name, "课程内容", StudyType.MEMORY, 3))
                else emptyList()
            val course = commit(MasteryCourse(name, request, "", points).withBooks(sources))
            title = ""
            goal = ""
            selectedBookIds = emptyList()
            creating = false
            archived = false
            courseId = course.id
            pointId = ""
            reviewing = false
            revising = false
            if (!manual) requestPlan(course, "", direct)
        }
    }

    fun startPlanning() {
        val c = course ?: return
        if (busy || c.archived || !c.confirmed || revising) return
        error = ""
        returnPoint = pointId
        pointId = ""
        revising = true
    }

    private fun leavePlanning() {
        revising = false
        pointId = returnPoint.takeIf { id -> course?.points?.any { it.id == id } == true }.orEmpty()
        returnPoint = ""
    }

    fun discuss(direct: Boolean = false) {
        val c = course ?: return
        if (c.archived || busy || c.confirmed && !revising) return
        if (planInput.isBlank() && !direct && (c.points.isNotEmpty() || c.planning.isNotEmpty())) return
        val draft = planInput
        if (draft.isNotBlank()) sending = Submission(c.id, "", draft)
        planInput = ""
        run("正在商议大纲") { requestPlan(c, draft.trim(), direct) }
    }

    private suspend fun requestPlan(c: MasteryCourse, text: String, direct: Boolean) {
        status = when {
            direct -> "正在拟定大纲"
            c.planning.isEmpty() && c.points.isEmpty() -> "正在核对目标与资料"
            else -> "正在商议大纲"
        }
        mayCancel = true
        val input = if (direct) listOf(text, "请按已有信息直接拟定大纲。").filter { it.isNotBlank() }.joinToString("\n") else text
        val updated = commit(tutor.plan(c, input, direct))
        notify(if (updated.points.isEmpty()) "导师已回复学习目标" else "大纲商议有新回复")
    }

    fun acceptPlan() {
        val c = course ?: return
        if (c.archived || c.confirmed && !revising) return
        run("正在确认大纲") {
            commit(c.acceptOutline())
            leavePlanning()
        }
    }

    fun discardPlan() {
        val c = course ?: return
        if (!revising || c.revision == null || c.archived) return
        run("正在保留原大纲") {
            commit(c.copy(revision = null, planning = c.planning + PlanMessage("保留原大纲，不应用这份修订。", learner = true)))
        }
    }

    fun showList(review: Boolean) {
        val c = course ?: return
        if (busy || !c.confirmed || c.archived) return
        leavePlanning()
        reviewing = review
        pointId = ""
        error = ""
    }

    fun defer() {
        val c = course ?: return
        val p = point ?: return
        if (busy || c.archived || p.progress.passed) return
        run("正在推迟本节") {
            val updated = c.withPoint(p.defer())
            val next = updated.following(p.id)?.id.orEmpty()
            commit(updated.copy(current = next))
            pointId = next
        }
    }

    fun voidQuestion(id: String) {
        val c = course ?: return
        val p = point ?: return
        if (c.archived || busy) return
        val corrected = p.voidQuestion(id)
        if (corrected != p) run("正在更正记录") {
            commit(c.withPoint(corrected))
            if (!corrected.progress.passed) reviewing = false
        }
    }

    private fun notify(message: String) {
        runCatching { services.notifyReady(message) }
    }

    fun archive() {
        val c = course ?: return
        run("正在更新课程") {
            commit(c.copy(archived = !c.archived))
            archived = !c.archived
            revising = false
            reviewing = false
            courseId = ""
            pointId = ""
        }
    }

    fun deleteCourse(id: String, purge: Boolean) {
        if (busy || notebook.busy || notebook.draft != null || courseId.isNotEmpty()) return
        val course = courses.find { it.id == id } ?: return
        run("正在删除课程") {
            deleting = true
            try {
                withContext(NonCancellable) {
                    services.forgetSide(id)
                    val finished = withContext(Dispatchers.IO) { store.delete(course.id, purge) }
                    if (!finished) error = "课程已移出列表。部分文件尚未处理，请检查存储空间和笔记文件，重启后会重试。"
                    courses = courses.filterNot { it.id == id }
                    notebook.deleted(id, purge)
                    planDrafts.remove(id)
                    course.points.forEach { p ->
                        questions.remove(p.id)
                        sketches.remove(p.id)
                        p.lines.forEach { it.quiz?.let { q -> answers.remove(q.id) } }
                    }
                }
            } finally { deleting = false }
        }
    }

    fun jumpToNote(note: StudyNote) {
        if (busy || notebook.busy || notebook.draft != null) return
        val c = courses.find { it.id == note.sourceCourse } ?: return
        val plan = note.planIndex()
        val point = c.points.find { p -> p.lines.any { it.id == note.message } }
        if (plan == null && point == null || plan != null && plan !in c.planning.indices) {
            notebook.error = "原回复已移除，摘录仍可查阅。"
            return
        }
        creating = false
        confirming = false
        archived = c.archived
        open(c)
        revising = plan != null && c.confirmed
        pointId = point?.id.orEmpty()
        reviewing = point?.progress?.passed == true
        notebook.focus = note
        notebook.open = false
    }

    fun show(link: PageLink) {
        val id = link.bookId.ifEmpty { course?.bookId.orEmpty() }
        if (books.none { it.id == id }) {
            error = "找不到原教材「${link.title}」，请在知识库重新导入。"
            return
        }
        runCatching { services.openPage(id, link.page) }.onFailure { error = "教材原页暂时无法打开。" }
    }

    fun applyConfirmation(expected: String = pointId) {
        val c = course ?: return
        val p = point ?: return
        if (busy || c.archived || expected != p.id) return
        confirming = false
        val change = if (p.claimed) p.undoConfirmation() else p.confirm(System.currentTimeMillis())
        run("正在更新掌握度") {
            commit(c.withPoint(change))
            if (!change.progress.passed) reviewing = false
        }
    }

    fun skip(qid: String) {
        val c = course ?: return
        val p = point ?: return
        if (c.archived || p.pending?.id != qid) return
        run("正在跳过此题") { commit(c.withPoint(p.skip(qid))) }
    }

    fun submit(qid: String, answer: String) {
        val c = course ?: return
        val p = point ?: return
        val q = p.pending ?: return
        if (c.archived || q.id != qid || answer.isBlank()) return
        run("正在批改", true) {
            val value = tutor.grade(q, answer.trim())
            val result = p.grade(qid, answer.trim(), value, System.currentTimeMillis())
            // Persist before requesting a follow-up. A failed fetch cannot lose or replay the grade.
            val saved = commit(c.withPoint(result))
            if (value == 1.0 && !result.progress.passed) {
                startedAt = System.nanoTime()
                status = StudyAction.QUIZ.status
                mayCancel = true
                request(saved, result, StudyAction.QUIZ, "")
            } else {
                notify(if (value < 1.0) "批改完成，请选择下一步" else "已通过，等待选择下一步")
            }
        }
    }

    fun send(action: StudyAction) {
        val c = course ?: return
        val p = point ?: return
        if (busy || c.archived || !c.confirmed || (action == StudyAction.QUIZ && p.pending != null)) return
        val sketch = if (action == StudyAction.ASK) sketches[p.id] else null
        val input = if (action == StudyAction.ASK) ask.trim().ifBlank {
            if (sketch != null) "请帮我检查这份草稿。" else ""
        } else ""
        if (action == StudyAction.ASK) {
            if (input.isEmpty()) return
            sending = Submission(c.id, p.id, ask.ifBlank { input })
            ask = ""
        }
        run(action.status, true) { request(c, p, action, input, sketch) }
    }

    private suspend fun request(
        c: MasteryCourse, p: StudyPoint, action: StudyAction, input: String, sketch: ByteArray? = null
    ) {
        if (action == StudyAction.QUIZ && p.progress.passed) reviewing = true
        val result = tutor.generate(c, p, action, input, sketch, review = reviewing)
        result.destination?.let {
            move(c, it)
            return
        }
        if (result.editOutline) {
            returnPoint = p.id
            pointId = ""
            revising = true
            sending = Submission(c.id, "", input)
            requestPlan(c, input, false)
            return
        }
        val newPoint = if (result.line.quiz != null) {
            val before = if (input.isEmpty()) p else p.copy(lines = p.lines + StudyLine(input, learner = true))
            before.present(result.line.quiz, result.line.sources)
        } else {
            val question = when (action) {
                StudyAction.ASK -> if (sketch != null) "附手写草稿\n$input" else input
                StudyAction.EXPLAIN -> "讲解此题"
                else -> "先做讲解"
            }
            p.copy(
                lines = p.lines + StudyLine(question, learner = true) + result.line,
                waiting = p.waiting && action == StudyAction.ASK
            )
        }
        commit(c.withPoint(newPoint))
        if (result.line.quiz != null && p.progress.passed) reviewing = true
        if (sketch != null && sketches[p.id] === sketch) {
            sketches.remove(p.id)
        }
        confirming = result.askToConfirm
        notify(if (result.line.quiz != null) "题目已备好" else "导师已回复")
    }
}
