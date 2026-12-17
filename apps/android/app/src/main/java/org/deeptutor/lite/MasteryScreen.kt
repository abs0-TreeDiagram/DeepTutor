package org.deeptutor.lite

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal fun studyDate(at: Long): String = DateTimeFormatter.ofPattern("M 月 d 日 HH:mm")
    .format(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()))

@Composable
fun MasteryScreen(services: TutorServices) {
    val s = services.mastery
    val book = s.notebook
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 860.dp
        Row(Modifier.fillMaxSize()) {
            if (!book.open || wide) Box(Modifier.weight(1f)) { MasteryContent(services) }
            if (book.open) {
                if (wide) VerticalDivider()
                Box(if (wide) Modifier.width(392.dp) else Modifier.fillMaxWidth()) { NotebookPanel(s) }
            }
        }
    }
    if (book.open) BackHandler(!services.pad && services.page == null) { book.close() }
    book.passage?.let { PassageDialog(book, it) }
}

@Composable
private fun MasteryContent(services: TutorServices) {
    val session = services.mastery
    val course = session.course
    val point = session.point
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    BackHandler((session.creating || course != null) && !services.pad && services.page == null) {
        if (session.busy) session.cancel() else session.back()
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        if (session.creating || course != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = session::back, enabled = !session.busy) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回")
                }
                Text(
                    when {
                        session.creating -> "创建精通之路"
                        point != null -> point.name
                        else -> course?.title.orEmpty()
                    },
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 2, overflow = TextOverflow.Ellipsis
                )
                if (course?.archived == true) Text("已归档", color = MaterialTheme.colorScheme.primary)
                else if (point != null && (point.claimed || !point.progress.passed)) {
                    TextButton(enabled = !session.busy, onClick = { session.confirming = true }) {
                        Text(if (point.claimed) "撤销确认" else "我已掌握")
                    }
                }
            }
        }
        if (course != null && course.confirmed && !course.archived) {
            ModeBar(session, course, now)
        }
        if (session.busy) StudyActivity(session)
        if (session.error.isNotEmpty()) {
            Surface(color = MaterialTheme.colorScheme.errorContainer, shape = RoundedCornerShape(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    androidx.compose.foundation.text.selection.SelectionContainer(
                        Modifier.weight(1f).heightIn(max = 120.dp).verticalScroll(rememberScrollState()).padding(12.dp)
                    ) { Text(session.error, style = MaterialTheme.typography.bodyMedium) }
                    TextButton(onClick = { session.error = "" }) { Text("关闭") }
                }
            }
        }
        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
            val wide = maxWidth >= 870.dp
            when {
                session.creating -> NewCourse(session)
                course == null -> CourseShelf(session, now)
                !course.confirmed || session.revising -> key(course.id) {
                    PlanningScreen(session, course, now, maxWidth >= 740.dp)
                }
                point == null -> key(course.id) { Outline(session, course, now) }
                else -> Row(Modifier.fillMaxSize()) {
                    if (wide) {
                        Box(Modifier.width(290.dp).fillMaxHeight().padding(end = 14.dp)) {
                            Outline(session, course, now, true)
                        }
                        VerticalDivider()
                    }
                    key(point.id) {
                        StudyPanel(session, course, point, now)
                    }
                }
            }
        }
    }
    if (course != null && point != null && session.confirming && !course.archived) {
        MasteryConfirmation(
            title = if (point.claimed) "撤销自主确认？" else "确认已掌握？",
            text = if (point.claimed) "将按实际作答重新计算「${point.name}」的掌握度和复习日期。"
                else "「${point.name}」将按连续答对至达标安排复习，尚未提交的题目会关闭，不计入作答次数。",
            accept = if (point.claimed) "撤销" else "确认掌握",
            close = { session.confirming = false }, onAccept = { session.applyConfirmation(point.id) }
        )
    }
}

@Composable
private fun StudyActivity(s: MasterySession) {
    var elapsed by remember(s.status) { mutableLongStateOf(0) }
    LaunchedEffect(s.status) {
        while (true) {
            elapsed = ((System.nanoTime() - s.startedAt) / 1_000_000_000).coerceAtLeast(0)
            delay(1000)
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp)
        val duration = when {
            elapsed < 2 -> ""
            elapsed < 60 -> " · $elapsed 秒"
            else -> " · ${elapsed / 60} 分 ${elapsed % 60} 秒"
        }
        Text(s.status + duration, Modifier.weight(1f).padding(10.dp), style = MaterialTheme.typography.labelLarge)
        if (s.mayCancel) TextButton(onClick = s::cancel) { Text("停止") }
    }
}

@Composable
internal fun MasteryConfirmation(
    title: String, text: String, accept: String, close: () -> Unit, onAccept: () -> Unit
) {
    AlertDialog(
        onDismissRequest = close, title = { Text(title) }, text = { Text(text) },
        confirmButton = { TextButton(onClick = { close(); onAccept() }) { Text(accept) } },
        dismissButton = { TextButton(onClick = close) { Text("取消") } }
    )
}

@Composable
private fun CourseShelf(s: MasterySession, now: Long) {
    var deleting by remember { mutableStateOf<MasteryCourse?>(null) }
    deleting?.let { c ->
        var purge by remember(c.id) { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("删除「${c.title}」？") },
            text = {
                Column {
                    Text("大纲、主对话、侧边对话、作答和复习记录将永久删除。知识库与长期记忆不受影响。")
                    Row(Modifier.fillMaxWidth().toggleable(purge, role = Role.Checkbox) { purge = it }
                        .padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(purge, null)
                        Text("同时删除本课程笔记与摘录", Modifier.padding(start = 10.dp))
                    }
                    if (!purge) Text("笔记和摘录会转入「独立笔记」，保留原课程与知识点名称。")
                }
            },
            confirmButton = {
                TextButton(enabled = !s.busy && !s.notebook.busy, onClick = {
                    deleting = null
                    s.deleteCourse(c.id, purge)
                }) { Text("永久删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("取消") } }
        )
    }
    val courses = s.courses.filter { it.archived == s.archived }
    val due = courses.sumOf { it.due(now).size }
    LazyColumn(
        modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("我的课程", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
                Button(onClick = s::begin, enabled = !s.busy) {
                    Icon(Icons.Default.Add, null)
                    Text("新建课程")
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(!s.archived, { s.archived = false }, { Text("学习中  ${s.courses.count { !it.archived }}") })
                FilterChip(s.archived, { s.archived = true }, { Text("已归档  ${s.courses.count { it.archived }}") })
            }
            if (due > 0) Text("有 $due 个知识点待复习。", color = MaterialTheme.colorScheme.primary)
        }
        if (courses.isEmpty() && !s.busy) item {
            Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Column(Modifier.fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(if (s.archived) "暂无归档课程" else "今天想学什么？", style = MaterialTheme.typography.titleLarge)
                    Text(if (s.archived) "归档后可以回看记录，课程暂停复习提醒。"
                        else "提供学习目标后，可以与导师商议大纲，也可以自己编写。")
                }
            }
        }
        items(courses, key = { it.id }) { c ->
            val completed = c.points.count { it.progress.passed }
            val pending = c.points.count { it.pending != null }
            val overdue = c.due(now).size
            Surface(
                shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surfaceContainerLow,
                modifier = Modifier.fillMaxWidth().clickable(enabled = !s.busy) { s.open(c) }
            ) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(c.title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge,
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val state = when {
                            c.archived -> "只读"
                            c.points.isEmpty() -> "商议中"
                            !c.confirmed -> "待确认"
                            c.revision != null -> "有修订待确认"
                            overdue > 0 -> "待复习 $overdue"
                            pending > 0 -> "待答 $pending"
                            else -> "已通过 $completed / ${c.points.size}"
                        }
                        Text(state, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                        IconButton(onClick = { deleting = c },
                            enabled = !s.busy && !s.notebook.busy && s.notebook.draft == null) {
                            Icon(Icons.Default.Delete, "删除课程 ${c.title}")
                        }
                    }
                    if (c.confirmed) LinearProgressIndicator(
                        progress = { completed.toFloat() / c.points.size.coerceAtLeast(1) },
                        modifier = Modifier.fillMaxWidth()
                    )
                    val current = c.points.find { it.id == c.current }
                    Text(
                        if (current != null) "上次学习 · ${current.name}"
                        else if (c.points.isEmpty()) c.goal.ifBlank { "继续与导师商议目标和范围" }
                        else "${c.points.size} 个知识点 · 预计 ${c.points.sumOf { it.capacity }} 题",
                        maxLines = 2, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

@Composable
private fun NewCourse(s: MasterySession) {
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        OutlinedTextField(
            s.title, { s.title = it.take(100) }, Modifier.fillMaxWidth(), enabled = !s.busy,
            label = { Text("课程名称") }, placeholder = { Text("例如，微分几何") }, singleLine = true
        )
        OutlinedTextField(
            s.goal, { s.goal = it.take(3000) }, Modifier.fillMaxWidth(), enabled = !s.busy, minLines = 3, maxLines = 8,
            label = { Text("学习目标与已有基础（可选）") },
            placeholder = { Text("例如，已学过多元微积分，想理解曲面上的两个基本形式。") }
        )
        Text("课程教材", style = MaterialTheme.typography.titleMedium)
        if (s.books.isEmpty()) Text("可以先在知识库添加教材，也可以直接创建课程。")
        else CourseBookPicker(s.books, s.selectedBookIds, !s.busy) { s.selectedBookIds = it }
        val ready = s.title.isNotBlank() && !s.busy
        Hint("导师会根据目标与教材，先确认影响大纲的缺项。信息充分时可直接给出初稿。")
        Button(onClick = { s.create(false) }, enabled = ready, modifier = Modifier.fillMaxWidth()) {
            Text("与导师商议大纲")
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = { s.create(false, direct = true) }, enabled = ready, modifier = Modifier.weight(1f)) {
                Text("直接拟定大纲")
            }
            OutlinedButton(onClick = { s.create(true) }, enabled = ready, modifier = Modifier.weight(1f)) {
                Text("自己编写大纲")
            }
        }
    }
}

@Composable
internal fun CourseBookPicker(books: List<Book>, selected: List<String>, enabled: Boolean, save: (List<String>) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val titles = books.associate { it.id to it.title }
    val available = selected.filter { it in titles }
    val label = when {
        selected.isEmpty() -> "选择教材（可多选）"
        available.size < selected.size -> "有 ${selected.size - available.size} 本教材已移除，请重新选择"
        selected.size == 1 -> titles.getValue(selected.first())
        else -> "已选 ${selected.size} 本 · " + selected.joinToString("、") { titles.getValue(it) }
    }
    OutlinedButton(enabled = enabled, onClick = { open = true }) {
        Text(label, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    if (!open) return
    var draft by rememberSaveable { mutableStateOf(available) }
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text("选择课程教材") },
        text = {
            Column {
                Hint("可以多选或留空。备课时按勾选顺序检索，附图只取首本有结果的教材。已有引文仍指向原书。")
                if (available.size < selected.size) Hint("保存后会解除本课程与已移除教材的关联。")
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("已选 ${draft.size} 本", Modifier.weight(1f))
                    TextButton(enabled = draft.isNotEmpty(), onClick = { draft = emptyList() }) { Text("清空选择") }
                }
                LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                    items(books, key = { it.id }) { book ->
                        val position = draft.indexOf(book.id)
                        val checked = position >= 0
                        Row(
                            Modifier.fillMaxWidth().toggleable(checked, role = Role.Checkbox) { on ->
                                draft = if (on) draft + book.id else draft - book.id
                            }.padding(vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Checkbox(checked, onCheckedChange = null, modifier = Modifier.padding(end = 12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(book.title)
                                Hint("${book.pages} 页" + if (checked) " · 第 ${position + 1} 本" else "")
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(enabled = enabled, onClick = {
                open = false
                val result = draft.filter { it in titles }
                if (result != selected) save(result)
            }) { Text("确定") }
        },
        dismissButton = { TextButton(onClick = { open = false }) { Text("取消") } }
    )
}

@Composable
internal fun Outline(s: MasterySession, c: MasteryCourse, now: Long, side: Boolean = false) {
    var editing by rememberSaveable(c.id) { mutableStateOf<String?>(null) }
    var archive by remember { mutableStateOf(false) }
    val editingPlan = s.revising || !c.confirmed
    val review = s.reviewing && !editingPlan && !c.archived
    val plan = remember(c, editingPlan) { if (editingPlan) c.workingPoints() else c.points }
    val points = if (review) c.reviews(now) else plan
    val changes = remember(c, editingPlan) { if (editingPlan) c.changeSummary() else emptyList() }
    val listState = rememberLazyListState()
    LaunchedEffect(review, c.revision, c.planning.size) { if (editingPlan || review) listState.scrollToItem(0) }
    LazyColumn(
        modifier = Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp)
    ) {
        item {
            val count = c.points.count { it.progress.passed }
            val amount = points.sumOf { it.capacity }
            Text(
                when {
                    side -> c.title
                    review -> "复习 · ${c.due(now).size} 个已到期"
                    !editingPlan -> "已通过 $count / ${c.points.size}"
                    c.revision != null -> "修订预览"
                    c.confirmed -> "已确认的大纲"
                    points.isEmpty() -> "学习目标"
                    else -> "大纲草稿"
                },
                style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis
            )
            if (points.isNotEmpty() && !review) Text("${points.size} 个知识点 · 预计 $amount 题", style = MaterialTheme.typography.bodyMedium)
            if (!side && !review) {
                val brief = if (editingPlan) c.revision?.brief ?: c.brief else c.brief
                if (brief.isNotBlank() || c.goal.isNotBlank()) {
                    RichText(brief.ifBlank { c.goal }, Modifier.padding(top = 8.dp))
                }
            }
            if (!side && !c.archived && !s.revising && !review) {
                CourseBookPicker(s.books, c.bookIds, !s.busy) { s.edit(c.withBooks(it)) }
            }
            if (!side && c.bookIds.isNotEmpty() && !c.archived && !s.revising && !review) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("备课时附教材原页给模型", Modifier.weight(1f))
                    Switch(c.useImage, { s.edit(c.copy(useImage = it)) }, enabled = !s.busy)
                }
            }
            if (review && points.isEmpty()) Hint("通过知识点后，可在这里复习。")
            if (review && points.isNotEmpty() && !side) Hint("已到期的知识点排在前面，也可以提前复习。")
            if (!side && !c.archived && !editingPlan) {
                val next = if (review) points.firstOrNull() else c.nextStudy()
                if (next != null) Button(
                    onClick = { s.study(next) }, enabled = !s.busy, modifier = Modifier.fillMaxWidth()
                ) {
                    val start = when {
                        review -> "开始复习"
                        next.pending != null -> "继续答题"
                        c.current.isEmpty() -> "开始学习"
                        else -> "继续学习"
                    }
                    Text("$start · ${next.name}", maxLines = 2, overflow = TextOverflow.Ellipsis)
                } else if (!review) Hint("已通过全部知识点，可在复习页随时回顾。")
            }
            if (editingPlan && !c.archived && !c.confirmed && points.isEmpty()) {
                Hint("拟定后，模块、知识点和预计题量会显示在这里。")
            }
            if (changes.isNotEmpty()) {
                Text("以下调整尚未生效", color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 8.dp))
            }
        }
        items(changes) { change -> Text(change, style = MaterialTheme.typography.bodyMedium) }
        itemsIndexed(points, key = { _, p -> p.id }) { i, p ->
            if (points.getOrNull(i - 1)?.module != p.module) {
                val expected = points.filter { it.module == p.module }.sumOf { it.capacity }
                Text(if (review) p.module else "${p.module} · $expected 题", Modifier.padding(vertical = 6.dp),
                    style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            }
            val selected = p.id == s.pointId
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerLow
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Column(
                        Modifier.weight(1f).clickable(enabled = !s.busy && !s.revising && (c.confirmed || !c.archived)) {
                            if (c.confirmed) s.study(p) else editing = p.id
                        }.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text(p.name, fontWeight = FontWeight.Medium)
                        val mark = when {
                            p.pending != null -> "待答题"
                            p.deferred -> "已推迟"
                            p.waiting -> "待选择"
                            p.claimed -> "自主确认"
                            p.progress.passed -> "已通过"
                            else -> "${p.type.label}型"
                        }
                        Text(if (editingPlan) "${p.type.label}型 · 预计 ${p.capacity} 题" else "$mark · ${p.capacity} 题 · ${StudyMath.format(p.progress.score)} / 0.9",
                            style = MaterialTheme.typography.bodySmall)
                        if (!c.archived) p.progress.next?.let { time ->
                            Text(if (time <= now) "已到复习时间" else "复习 · ${studyDate(time)}",
                                color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                        }
                    }
                    if (!c.archived && !side && !s.revising && c.revision == null) TextButton(onClick = { editing = p.id }, enabled = !s.busy) {
                        Text(if (c.confirmed) "题量" else "编辑")
                    }
                }
            }
        }
        if (!c.archived && !c.confirmed) item {
            OutlinedButton(
                onClick = { editing = masteryId() },
                enabled = !s.busy, modifier = Modifier.fillMaxWidth()
            ) { Text("添加知识点") }
        }
        if (!side && !s.revising && !review) item {
            TextButton(onClick = { archive = true }, enabled = !s.busy) {
                Text(if (c.archived) "恢复课程" else "归档课程")
            }
        }
    }
    if (archive) {
        MasteryConfirmation(
            if (c.archived) "恢复课程？" else "归档课程？",
            if (c.archived) "恢复后，已到期的知识点会重新进入待复习列表。"
            else "归档后暂停复习提醒，可以查阅学习记录。掌握度、待答题和复习日期都会保留。",
            if (c.archived) "恢复" else "归档", { archive = false }, s::archive
        )
    }
    editing?.let { id ->
        val original = c.points.find { it.id == id } ?: StudyPoint(
            "新知识点", c.points.lastOrNull()?.module ?: "课程内容", StudyType.MEMORY, 3, id
        )
        PointEditor(c, original, { editing = null }) { updated ->
            s.edit(c.copy(points = updated))
            editing = null
        }
    }
}

@Composable
private fun PointEditor(c: MasteryCourse, p: StudyPoint, cancel: () -> Unit, save: (List<StudyPoint>) -> Unit) {
    var name by rememberSaveable(p.id) { mutableStateOf(p.name) }
    var module by rememberSaveable(p.id) { mutableStateOf(p.module) }
    var type by rememberSaveable(p.id) { mutableStateOf(p.type) }
    var capacity by rememberSaveable(p.id) { mutableIntStateOf(p.capacity) }
    val isNew = c.points.none { it.id == p.id }
    AlertDialog(
        onDismissRequest = cancel,
        title = { Text(if (isNew) "添加知识点" else if (c.confirmed) "调整题量" else "编辑知识点") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!c.confirmed) {
                    OutlinedTextField(module, { module = it.take(120) }, label = { Text("模块") }, singleLine = true)
                    OutlinedTextField(name, { name = it.take(240) }, label = { Text("知识点") }, minLines = 2)
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        StudyType.entries.forEach {
                            FilterChip(it == type, { type = it }, { Text(it.label + "型") })
                        }
                    }
                } else Text(name)
                Text("预计题量")
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    (1..5).forEach {
                        FilterChip(it == capacity, { capacity = it }, { Text(it.toString()) })
                    }
                }
                if (c.confirmed) Text("从下一次作答起生效，保留已有成绩和复习日期。")
                else if (!isNew && c.points.size > 1) {
                    TextButton(onClick = { save(c.points.filterNot { it.id == p.id }) }) { Text("移除知识点") }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val updated = p.copy(name = name.trim(), module = module.trim(), type = type, capacity = capacity)
                save(if (isNew) c.points + updated else c.points.map { if (it.id == p.id) updated else it })
            }, enabled = name.isNotBlank() && module.isNotBlank()) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = cancel) { Text("取消") } }
    )
}
