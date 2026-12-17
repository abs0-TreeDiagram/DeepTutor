package org.deeptutor.lite

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.util.Base64

internal const val ALL_NOTES = "*"

internal class StudyNotebook(
    private val s: MasterySession, private val scope: CoroutineScope, private val store: StudyNoteStore
) {
    private val changes = Mutex()
    var entries by mutableStateOf<List<StudyNote>>(emptyList())
        private set
    var open by mutableStateOf(false)
    private var pinned by mutableStateOf<Pair<String, String>?>(null)
    val course get() = pinned?.first ?: s.courseId.ifBlank { ALL_NOTES }
    val point get() = pinned?.second ?: s.pointId.ifBlank { ALL_NOTES }
    var draft by mutableStateOf<StudyNote?>(null)
    var passage by mutableStateOf<StudyNote?>(null)
    var selection by mutableStateOf<Pair<String, () -> Unit>?>(null)
    var focus by mutableStateOf<StudyNote?>(null)
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf("")
    var discard by mutableStateOf(false)
    var query by mutableStateOf("")
    var tab by mutableIntStateOf(0)

    suspend fun load(warn: (String) -> Unit) = changes.withLock {
        val courses = s.courses
        entries = withContext(Dispatchers.IO) { store.load(courses, warn) }
    }

    suspend fun reconcile(c: MasteryCourse) = changes.withLock {
        val next = entries.map { it.reconcile(c) }
        val changed = next.filterIndexed { i, note -> note != entries[i] }
        entries = next
        draft = draft?.reconcile(c)
        passage = passage?.reconcile(c)
        if (pinned != null && course == c.id && point != ALL_NOTES && c.points.none { it.id == point }) {
            choose(c.id, "")
        }
        if (changed.isNotEmpty()) {
            try {
                withContext(Dispatchers.IO) { changed.forEach { store.save(it) } }
            } catch (_: Exception) {
                error = "笔记位置尚未写入，下次打开时将重新核对。"
            }
        }
    }

    fun deleted(id: String, purge: Boolean) {
        entries = entries.mapNotNull { it.afterDeletion(id, purge) }
        focus = null
        passage = null
        selection = null
        if (course == id) choose("")
    }

    fun choose(id: String, kp: String = ALL_NOTES) {
        pinned = id to kp
        query = ""
        tab = 0
    }

    fun show() {
        if (draft == null) {
            pinned = null
            query = ""
            tab = 0
        }
        open = true
    }

    fun close() {
        if (busy) return
        if (draft != null) discard = true else open = false
    }

    fun blank() = StudyNote(course = course.takeUnless { it == ALL_NOTES }.orEmpty(),
        point = point.takeUnless { it == ALL_NOTES }.orEmpty())

    fun attachSketch(bytes: ByteArray) {
        if (busy) return
        if (!open) show()
        val note = draft ?: blank()
        if (note.image.isNotEmpty()) {
            error = "笔记中已有一张手写图，请先移除或新建笔记。"
            return
        }
        draft = note.copy(image = Base64.getEncoder().encodeToString(bytes))
    }

    fun selected(c: MasteryCourse, p: StudyPoint?, message: String, range: JSONObject) {
        selection = null
        if (s.courseId != c.id || (p?.id ?: "") != s.pointId || busy) return
        error = ""
        val text = range.optString("quote")
        if (text.isBlank()) return
        if (text.length > 40000) {
            s.error = "所选文字过长，请分段摘录。"
            return
        }
        val start = range.optInt("start")
        passage = entries.find { it.session == c.id && it.message == message && it.start == start && it.quote == text }
            ?: StudyNote(course = c.id, point = p?.id.orEmpty(), origin = noteFolder(c, p),
                quote = text, markdown = range.optString("markdown"), sourceCourse = c.id, session = c.id,
                message = message, start = start, prefix = range.optString("prefix"), suffix = range.optString("suffix"))
    }

    fun edit(note: StudyNote) {
        draft = note
        open = true
        error = ""
    }

    fun write(note: StudyNote, remove: Boolean = false, fromEditor: Boolean = true) {
        if (busy || s.deleting) return
        busy = true
        error = ""
        scope.launch {
            try {
                changes.withLock {
                    val found = entries.find { it.id == note.id }
                    check((found?.updated ?: 0L) == note.updated && (!remove || found != null)) { "笔记已变更，请重新打开。" }
                    val c = s.courses.find { it.id == note.course }
                    val p = c?.points?.find { it.id == note.point }
                    require(c != null || note.course.isEmpty()) { "请选择有效课程或独立笔记。" }
                    require(p != null || note.point.isEmpty()) { "请选择有效知识点或取消关联。" }
                    val now = maxOf(System.currentTimeMillis(), note.updated + 1)
                    val saved = note.copy(created = found?.created ?: now, updated = now,
                        origin = note.origin.ifEmpty { noteFolder(c, p) })
                    withContext(NonCancellable + Dispatchers.IO) {
                        if (remove) store.remove(note.id) else store.save(saved)
                    }
                    entries = (if (remove) emptyList() else listOf(saved)) + entries.filterNot { it.id == note.id }
                    if (fromEditor) {
                        draft = null
                        if (!remove) {
                            if (pinned != null || course != saved.course || point != saved.point) {
                                choose(saved.course, saved.point)
                            } else {
                                query = ""
                                tab = 0
                            }
                        }
                    }
                    passage = null
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: "笔记未能保存，请重试。"
                if (!open) s.error = error
            } finally { busy = false }
        }
    }

    fun quote(n: StudyNote) {
        val c = s.course ?: return
        if (c.archived || s.busy || n.text.isBlank()) return
        val planning = !c.confirmed || s.revising
        val input = if (planning) s.planInput else s.ask
        val next = (input + "\n\n" + n.text.prependIndent("> ")).trim() + "\n\n"
        if (planning && next.length > 4000) {
            error = "引用后将超出商议输入框的长度限制，请分段复制。"
            return
        }
        if (planning) s.planInput = next else if (s.point != null) s.ask = next else return
        open = false
    }
}
