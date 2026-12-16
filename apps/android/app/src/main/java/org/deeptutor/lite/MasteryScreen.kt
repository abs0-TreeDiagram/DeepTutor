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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
    val session = remember(services) {
        services.retained.getOrPut("mastery") { MasterySession(services) } as MasterySession
    }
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
        if (session.busy) StudyActivity(session)
        if (session.error.isNotEmpty()) {
            Surface(color = MaterialTheme.colorScheme.errorContainer, shape = RoundedCornerShape(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(session.error, Modifier.weight(1f).padding(12.dp), style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = { session.error = "" }) { Text("关闭") }
                }
            }
        }
        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
            val wide = maxWidth >= 870.dp
            when {
                session.creating -> NewCourse(session)
                course == null -> CourseShelf(session, now)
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
private fun MasteryConfirmation(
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
                        else "填写学习目标，选择一本教材或自行拟定大纲。每个知识点都可以从练习或讲解开始。")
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
                            !c.confirmed -> "待确认"
                            c.archived -> "只读"
                            overdue > 0 -> "待复习 $overdue"
                            pending > 0 -> "待答 $pending"
                            else -> "已通过 $completed / ${c.points.size}"
                        }
                        Text(state, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    }
                    if (c.confirmed) LinearProgressIndicator(
                        progress = { completed.toFloat() / c.points.size.coerceAtLeast(1) },
                        modifier = Modifier.fillMaxWidth()
                    )
                    val current = c.points.find { it.id == c.current }
                    Text(
                        if (current != null) "上次学习 · ${current.name}" else "${c.points.size} 个知识点 · 预计 ${c.points.sumOf { it.capacity }} 题",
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
        else {
            Column {
                BookOption("不指定教材", s.book.isEmpty(), !s.busy) { s.book = "" }
                s.books.forEach { book ->
                    BookOption(book.title, s.book == book.id, !s.busy) { s.book = book.id }
                }
            }
        }
        val ready = s.title.isNotBlank() && !s.busy
        Button(onClick = { s.create(false) }, enabled = ready, modifier = Modifier.fillMaxWidth()) {
            Text("请导师拟定大纲")
        }
        OutlinedButton(onClick = { s.create(true) }, enabled = ready, modifier = Modifier.fillMaxWidth()) {
            Text("自己编写大纲")
        }
    }
}

@Composable
private fun BookOption(label: String, selected: Boolean, enabled: Boolean, onPick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onPick), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = selected, onClick = null, enabled = enabled, modifier = Modifier.padding(12.dp))
        Text(label, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun Outline(s: MasterySession, c: MasteryCourse, now: Long, side: Boolean = false) {
    var editing by rememberSaveable(c.id) { mutableStateOf<String?>(null) }
    var pickBook by remember { mutableStateOf(false) }
    var archive by remember { mutableStateOf(false) }
    var review by rememberSaveable { mutableStateOf(false) }
    val due = c.due(now)
    val points = if (review && !c.archived) due else c.points
    val listState = rememberLazyListState()
    LazyColumn(
        modifier = Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp)
    ) {
        item {
            val count = c.points.count { it.progress.passed }
            val amount = c.points.sumOf { it.capacity }
            Text(
                if (side) c.title else if (c.confirmed) "已通过 $count / ${c.points.size}" else "确认课程大纲",
                style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis
            )
            Text("${c.points.size} 个知识点 · 预计 $amount 题", style = MaterialTheme.typography.bodyMedium)
            if (!side && c.goal.isNotEmpty()) Text(c.goal, Modifier.padding(top = 8.dp))
            if (!side && !c.archived) {
                val name = if (c.bookId.isEmpty()) "添加教材"
                    else s.books.find { it.id == c.bookId }?.title ?: "教材已移除，重新选择"
                OutlinedButton(enabled = !s.busy, onClick = { pickBook = true }) {
                    Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (!side && c.bookId.isNotEmpty() && !c.archived) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("备课时附教材原页给模型", Modifier.weight(1f))
                    Switch(c.useImage, { s.edit(c.copy(useImage = it)) }, enabled = !s.busy)
                }
            }
            if (!c.archived && c.confirmed) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(!review, { review = false }, { Text("大纲") })
                    FilterChip(review, { review = true }, { Text("待复习 ${due.size}") })
                }
                if (review && due.isEmpty()) Text("当前没有到期的知识点。")
                val last = c.points.firstOrNull { it.id == c.current }
                if (!side && last != null && !review) Button(
                    onClick = { s.study(last) }, enabled = !s.busy, modifier = Modifier.fillMaxWidth()
                ) { Text("继续学习 · ${last.name}", maxLines = 2, overflow = TextOverflow.Ellipsis) }
            }
            if (!c.confirmed && !c.archived) {
                Text("可调整题量或编辑知识点。确认后，再选择想学的内容。", Modifier.padding(vertical = 8.dp))
                Button(
                    onClick = { s.edit(c.copy(confirmed = true)) }, modifier = Modifier.fillMaxWidth(),
                    enabled = !s.busy && c.points.isNotEmpty()
                ) { Text("确认大纲") }
            }
        }
        itemsIndexed(points, key = { _, p -> p.id }) { i, p ->
            if (points.getOrNull(i - 1)?.module != p.module) {
                val expected = c.points.filter { it.module == p.module }.sumOf { it.capacity }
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
                        Modifier.weight(1f).clickable(enabled = !s.busy && (c.confirmed || !c.archived)) {
                            if (c.confirmed) s.study(p) else editing = p.id
                        }.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text(p.name, fontWeight = FontWeight.Medium)
                        val mark = when {
                            p.pending != null -> "待答题"
                            p.waiting -> "待选择"
                            p.claimed -> "自主确认"
                            p.progress.passed -> "已通过"
                            else -> "${p.type.label}型"
                        }
                        Text("$mark · ${p.capacity} 题 · ${StudyMath.format(p.progress.score)} / 0.9",
                            style = MaterialTheme.typography.bodySmall)
                        if (!c.archived) p.progress.next?.let { time ->
                            Text(if (time <= now) "已到复习时间" else "复习 · ${studyDate(time)}",
                                color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                        }
                    }
                    if (!c.archived && !side) TextButton(onClick = { editing = p.id }, enabled = !s.busy) {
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
        if (!side) item {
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
    if (pickBook) AlertDialog(
        onDismissRequest = { pickBook = false },
        title = { Text("选择课程教材") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("从下次备课起使用所选教材。已保存的题目和引文仍对应原书。")
                BookOption("不指定教材", c.bookId.isEmpty(), true) {
                    pickBook = false
                    s.edit(c.copy(bookId = ""))
                }
                s.books.forEach { book ->
                    BookOption(book.title, book.id == c.bookId, true) {
                        pickBook = false
                        s.edit(c.copy(bookId = book.id))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { pickBook = false }) { Text("关闭") } }
    )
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
