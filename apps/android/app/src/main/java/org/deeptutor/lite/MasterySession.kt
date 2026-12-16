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
    var book by mutableStateOf("")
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
                throw e
            } catch (e: JSONException) {
                error = "导师返回的格式不完整，请重试。"
            } catch (e: Exception) {
                error = e.message?.take(230) ?: "操作未完成，请重试。"
            } finally {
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
        }
        return updated
    }

    fun edit(next: MasteryCourse) {
        if (course?.archived != false || next.archived || next.id != courseId) return
        run("正在保存") { commit(next) }
    }

    fun open(c: MasteryCourse) {
        if (busy) return
        error = ""
        courseId = c.id
        pointId = ""
    }

    fun study(p: StudyPoint) {
        if (busy || p.id == pointId) return
        val c = course ?: return
        if (!c.confirmed || p !in c.points) return
        error = ""
        confirming = false
        pointId = p.id
        if (!c.archived && c.current != p.id) edit(c.copy(current = p.id))
    }

    fun back() {
        if (busy) return
        error = ""
        confirming = false
        when {
            creating -> creating = false
            pointId.isNotEmpty() -> pointId = ""
            else -> courseId = ""
        }
    }

    fun begin() {
        if (busy) return
        creating = true
        if (books.none { it.id == book }) book = ""
    }

    fun create(manual: Boolean) {
        val name = title.trim()
        if (name.isEmpty() || !creating) return
        val request = goal.trim()
        val source = book
        run(if (manual) "正在创建课程" else "正在拟定大纲", !manual) {
            val points = if (manual) listOf(StudyPoint(name, "课程内容", StudyType.MEMORY, 3))
                else tutor.create(name, request, source)
            val course = commit(MasteryCourse(name, request, source, points))
            title = ""
            goal = ""
            book = ""
            creating = false
            archived = false
            courseId = course.id
            pointId = ""
            if (!manual) notify("课程大纲已生成")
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
            courseId = ""
            pointId = ""
        }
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
        edit(c.withPoint(change))
    }

    fun skip(qid: String) {
        val c = course ?: return
        val p = point ?: return
        if (c.archived || p.pending?.id != qid) return
        edit(c.withPoint(p.skip(qid)))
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
        if (c.archived || !c.confirmed || (action == StudyAction.QUIZ && p.pending != null)) return
        val sketch = if (action == StudyAction.ASK) sketches[p.id] else null
        val input = if (action == StudyAction.ASK) ask.trim().ifBlank {
            if (sketch != null) "请帮我检查这份草稿。" else ""
        } else ""
        if (action == StudyAction.ASK && input.isEmpty()) return
        run(action.status, true) { request(c, p, action, input, sketch) }
    }

    private suspend fun request(
        c: MasteryCourse, p: StudyPoint, action: StudyAction, input: String, sketch: ByteArray? = null
    ) {
        val result = tutor.generate(c, p, action, input, sketch)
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
        if (sketch != null && sketches[p.id] === sketch) {
            sketches.remove(p.id)
        }
        if (input.isNotEmpty() && ask.trim() == input) {
            ask = ""
        }
        confirming = result.askToConfirm
        notify(if (result.line.quiz != null) "题目已备好" else "导师已回复")
    }
}
