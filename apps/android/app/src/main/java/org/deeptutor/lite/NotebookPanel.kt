package org.deeptutor.lite

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Base64

private val styles = linkedMapOf("yellow" to "浅黄", "green" to "青绿", "blue" to "浅蓝",
    "underline" to "下划线", "plain" to "仅摘录")

internal fun ink(style: String) = when (style) {
    "yellow" -> Color(0xFFE5B53B)
    "green" -> Color(0xFF38AD84)
    "blue" -> Color(0xFF69A0EB)
    "underline" -> Color(0xFFD68232)
    else -> Color(0xFF84908F)
}

@Composable
private fun StylePicker(style: String, change: (String) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        styles.forEach { (id, label) ->
            FilterChip(style == id, { change(id) }, { Text(label) }, leadingIcon = {
                Box(Modifier.size(12.dp).background(ink(id), CircleShape))
            })
        }
    }
}

@Composable
internal fun PassageDialog(book: StudyNotebook, note: StudyNote) {
    var style by remember(note.id) { mutableStateOf(if (note.created > 0) note.style else "yellow") }
    AlertDialog(
        onDismissRequest = { if (!book.busy) book.passage = null },
        title = { Text("标注与摘录") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(note.quote, maxLines = 6, overflow = TextOverflow.Ellipsis)
                StylePicker(style) { style = it }
                val draft = book.draft
                if (draft != null) {
                    TextButton(enabled = !book.busy, onClick = {
                        book.draft = draft.insert(note)
                        book.passage = null
                    }) { Text("插入正在编辑的笔记") }
                } else {
                    TextButton(enabled = !book.busy, onClick = {
                        book.edit(note.copy(style = style))
                        book.passage = null
                    }) { Text("添加批注或调整归属") }
                }
                if (book.error.isNotEmpty()) Text(book.error, color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            Button(enabled = !book.busy, onClick = { book.write(note.copy(style = style), fromEditor = false) }) {
                Text("保存")
            }
        },
        dismissButton = { TextButton(enabled = !book.busy, onClick = { book.passage = null }) { Text("取消") } }
    )
}

private fun StudyNote.insert(n: StudyNote): StudyNote {
    val copy = n.excerpt.prependIndent("> ") + if (n.origin.isBlank()) "" else "\n\n— ${n.origin}"
    return copy(body = listOf(body, copy).filter { it.isNotBlank() }.joinToString("\n\n"))
}

@Composable
private fun Picker(label: String, options: List<Pair<String, String>>, modifier: Modifier,
                   select: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 10.dp)) {
            Text(label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("⌄")
        }
        DropdownMenu(open, { open = false }, modifier = Modifier.widthIn(max = 355.dp).heightIn(max = 380.dp)) {
            options.forEach { (id, name) ->
                DropdownMenuItem(text = { Text(name) }, onClick = { open = false; select(id) })
            }
        }
    }
}

@Composable
private fun FolderPicker(courses: List<MasteryCourse>, course: String, point: String, editing: Boolean,
                         change: (String, String) -> Unit) {
    val c = courses.find { it.id == course }
    val all = if (editing) "" else ALL_NOTES
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
        val names = buildList {
            if (!editing) add(ALL_NOTES to "全部课程")
            add("" to "独立笔记")
            courses.forEach { add(it.id to it.title + if (it.archived) "（已归档）" else "") }
        }
        Picker(names.find { it.first == course }?.second ?: "选择课程", names, Modifier.weight(1f)) { change(it, all) }
        if (c != null) {
            val points = buildList {
                if (!editing) add(ALL_NOTES to "全部知识点")
                add("" to "无 KP 对应的笔记")
                c.points.forEach { add(it.id to "${it.module} / ${it.name}") }
            }
            Picker(points.find { it.first == point }?.second ?: "选择知识点", points, Modifier.weight(1.3f)) {
                change(c.id, it)
            }
        }
    }
}

@Composable
private fun NoteContent(note: StudyNote, editor: Boolean = false) {
    if (note.quote.isNotEmpty()) {
        Surface(shape = RoundedCornerShape(10.dp), color = ink(note.style).copy(alpha = 0.16f)) {
            Column(Modifier.fillMaxWidth().padding(12.dp)) {
                Text(styles[note.style].orEmpty(), style = MaterialTheme.typography.labelMedium)
                RichText(note.excerpt)
            }
        }
    }
    if (!editor && note.body.isNotBlank()) RichText(note.body)
    if (note.image.isNotEmpty()) {
        val image by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, note.image) {
            value = withContext(Dispatchers.Default) {
                runCatching {
                    val bytes = Base64.getDecoder().decode(note.image)
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                }.getOrNull()
            }
        }
        image?.let { Image(it, "手写图", Modifier.fillMaxWidth().heightIn(max = 420.dp)) }
    }
}

@Composable
private fun NoteEditor(s: MasterySession, note: StudyNote) {
    val book = s.notebook
    var preview by remember(note.id) { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = book::close, enabled = !book.busy) { Text("取消") }
        Spacer(Modifier.weight(1f))
        TextButton(onClick = { preview = !preview }) { Text(if (preview) "编辑" else "预览") }
        Button(onClick = { book.write(note) }, enabled = note.complete && !book.busy) { Text("保存笔记") }
    }
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        FolderPicker(s.courses, note.course, note.point, true) { c, p -> book.draft = note.copy(course = c, point = p) }
        if (preview) {
            if (note.title.isNotBlank()) Text(note.title, style = MaterialTheme.typography.titleLarge)
            NoteContent(note)
        } else {
            OutlinedTextField(note.title, { book.draft = note.copy(title = it.take(256)) },
                label = { Text("标题（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            if (note.quote.isNotEmpty()) StylePicker(note.style) { book.draft = note.copy(style = it) }
            NoteContent(note, editor = true)
            if (note.image.isNotEmpty()) TextButton(onClick = { book.draft = note.copy(image = "") }) { Text("移除手写图") }
            OutlinedTextField(note.body, { book.draft = note.copy(body = it) },
                modifier = Modifier.fillMaxWidth(), enabled = !book.busy, minLines = 6,
                label = { Text(if (note.quote.isEmpty()) "正文" else "批注") })
            Hint("支持 Markdown 和数学公式。打开草稿，可将手写内容插入这篇笔记。")
        }
        if (note.origin.isNotEmpty()) Hint("原位置　${note.origin}")
        Spacer(Modifier.height(16.dp))
    }
}

private fun StudyNotebook.groups(courses: List<MasteryCourse>): List<Pair<String, List<StudyNote>>> {
    val search = query.trim()
    val filtered = entries.filter {
        (course == ALL_NOTES || it.course == course) && (point == ALL_NOTES || it.point == point) &&
            (tab == 0 || (tab == 1) == it.quote.isEmpty())
    }.groupBy { it.course to it.point }
    val order = courses.flatMap { c -> c.points.map { c.id to it.id } + (c.id to "") }
    return (order + filtered.keys).distinct().mapNotNull { (cid, pid) ->
        val group = filtered[cid to pid] ?: return@mapNotNull null
        val c = courses.find { it.id == cid }
        val label = noteFolder(c, c?.points?.find { it.id == pid })
        val matches = if (search.isEmpty() || label.contains(search, true)) group else
            group.filter { it.text.contains(search, true) || it.origin.contains(search, true) }
        if (matches.isEmpty()) null else label to matches
    }
}

@Composable
private fun NoteCard(s: MasterySession, n: StudyNote) {
    val book = s.notebook
    var removing by remember { mutableStateOf(false) }
    var insert by remember { mutableStateOf(false) }
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (n.title.isNotBlank()) Text(n.title, style = MaterialTheme.typography.titleMedium)
            NoteContent(n)
            val course = s.courses.find { it.id == n.course }
            val folder = noteFolder(course, course?.points?.find { it.id == n.point })
            if (n.origin.isNotBlank() && n.origin != folder) Hint("原位置　${n.origin}")
            Hint(studyDate(n.created))
            if (n.quote.isNotBlank() && n.message.isBlank()) Hint("原回复已移除，摘录仍保留。")
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                if (n.message.isNotEmpty()) TextButton(enabled = !s.busy, onClick = { s.jumpToNote(n) }) { Text("返回原文") }
                TextButton(onClick = { book.edit(n) }) { Text("编辑") }
                if (n.quote.isNotBlank()) TextButton(onClick = { insert = !insert }) { Text("插入笔记") }
                if (s.course?.archived == false && (s.point != null || s.revising || s.course?.confirmed == false)
                    && n.text.isNotBlank()) {
                    TextButton(enabled = !s.busy, onClick = { book.quote(n) }) { Text("引用文字") }
                }
                TextButton(onClick = { removing = true }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            }
            if (insert) {
                val options = listOf("" to "新建笔记") + book.entries.filter { it.quote.isBlank() }.map {
                    it.id to (it.title.ifBlank { it.body.take(28) }.ifBlank { "手写图" } + " · " + it.origin)
                }
                Picker("选择要插入的笔记", options, Modifier.fillMaxWidth()) { id ->
                    val target = book.entries.find { it.id == id } ?: StudyNote(course = n.course, point = n.point)
                    book.edit(target.insert(n))
                }
            }
        }
    }
    if (removing) AlertDialog(
        onDismissRequest = { removing = false },
        title = { Text(if (n.quote.isEmpty()) "删除笔记？" else "删除标注、摘录及批注？") },
        text = { Text("删除后无法恢复。已经插入其他笔记的内容会保留。") },
        confirmButton = { TextButton(enabled = !book.busy, onClick = {
            removing = false
            book.write(n, remove = true, fromEditor = false)
        }) { Text("确认删除") } },
        dismissButton = { TextButton(onClick = { removing = false }) { Text("取消") } }
    )
}

@Composable
internal fun NotebookPanel(s: MasterySession) {
    val book = s.notebook
    Column(Modifier.fillMaxSize().imePadding().padding(horizontal = 14.dp, vertical = 8.dp)) {
        if (book.error.isNotEmpty()) Text(book.error, color = MaterialTheme.colorScheme.error)
        val draft = book.draft
        if (draft != null) NoteEditor(s, draft) else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { book.choose(ALL_NOTES) }) { Text("全部笔记") }
                Spacer(Modifier.weight(1f))
                FilledTonalButton(onClick = { book.edit(book.blank()) }, enabled = !book.busy && !s.deleting) {
                    Text("新建笔记")
                }
            }
            FolderPicker(s.courses, book.course, book.point, false) { course, point -> book.choose(course, point) }
            OutlinedTextField(book.query, { book.query = it }, Modifier.fillMaxWidth(), singleLine = true,
                placeholder = { Text("搜索笔记、摘录和出处") })
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("全部", "我的笔记", "标注与摘录").forEachIndexed { i, label ->
                    FilterChip(i == book.tab, { book.tab = i }, { Text(label) })
                }
            }
            val groups = remember(s.courses, book.entries, book.course, book.point, book.query, book.tab) {
                book.groups(s.courses)
            }
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (groups.isEmpty()) item {
                    Hint(if (book.query.isEmpty()) "长按导师回复并选择「标注 / 摘录」，或新建一篇笔记。" else "未找到匹配内容。")
                }
                groups.forEach { (label, notes) ->
                    item { Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary) }
                    items(notes, key = { it.id }) { NoteCard(s, it) }
                }
            }
        }
    }
    if (book.discard) AlertDialog(
        onDismissRequest = { book.discard = false }, title = { Text("放弃未保存的修改？") },
        confirmButton = { TextButton(onClick = { book.draft = null; book.discard = false; book.error = "" }) { Text("放弃修改") } },
        dismissButton = { TextButton(onClick = { book.discard = false }) { Text("继续编辑") } }
    )
}
