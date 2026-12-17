package org.deeptutor.lite

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

@Composable
internal fun StudyPanel(s: MasterySession, c: MasteryCourse, p: StudyPoint, now: Long) {
    val pending = p.pending
    val scroll = rememberLazyListState()
    val coroutine = rememberCoroutineScope()
    val last = p.lines.lastOrNull()
    val latestGrade = p.lines.lastOrNull { !it.voided && (it.credit != null || it.simulated > 0) }?.id
    val grade = p.progress
    val due = grade.next
    val closed = c.archived
    // Scroll to the beginning of a new response only once. Height changes as
    // formulas render and later manual scrolling must never pin the learner.
    var lastShown by rememberSaveable(p.id) { mutableStateOf("") }
    val submitted = s.pendingText
    val anchor = "${last?.id}/$latestGrade"
    val focus = s.notebook.focus
    LaunchedEffect(anchor, focus, submitted) {
        val selected = p.lines.indexOfFirst { it.id == focus?.message }
        if (submitted != null) {
            scroll.scrollToItem(p.lines.size + 1)
        } else if (selected >= 0) {
            scroll.scrollToItem(selected + 1)
            lastShown = anchor
            kotlinx.coroutines.delay(2500)
            if (s.notebook.focus == focus) s.notebook.focus = null
        } else if (last != null && anchor != lastShown) {
            val index = p.lines.indexOfFirst { it.unanswered }.takeIf { it >= 0 && last.quiz != null }
                ?: p.lines.lastIndex
            scroll.scrollToItem(index + 1)
            lastShown = anchor
        }
    }
    Column(Modifier.fillMaxSize().padding(start = 8.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp)
        ) {
            val progress = if (grade.passed) "已通过" else "预计 ${p.capacity} 题"
            Text(
                "$progress · ${StudyMath.format(grade.score)}/0.9 · 已答 ${grade.attempts} 题",
                Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary
            )
            if (pending != null && last?.quiz == null) {
                TextButton(onClick = {
                    val index = p.lines.indexOfFirst { it.unanswered }
                    if (index >= 0) coroutine.launch { scroll.scrollToItem(index + 1) }
                }) { Text("返回待答题") }
            }
        }
        LazyColumn(
            state = scroll, modifier = Modifier.fillMaxWidth().weight(1f),
            contentPadding = PaddingValues(vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item(key = "heading") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(p.module, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
                    Text(p.name, style = MaterialTheme.typography.headlineSmall)
                    if (due != null && !closed) Text(if (due <= now) "这节内容已到复习时间。" else "下次复习 · ${studyDate(due)}")
                }
            }
            items(p.lines, key = { it.id }) { entry ->
                when {
                    entry.quiz != null -> QuizCard(s, entry, closed, if (entry.id == latestGrade) grade.score else null)
                    entry.simulated > 0 -> Text("已自主确认掌握。", color = MaterialTheme.colorScheme.primary)
                    entry.learner -> LearnerBubble(entry.text)
                    else -> Column {
                        TutorReplyText(s, c, p, entry.id, entry.text)
                        StudySources(s, entry.sources)
                    }
                }
            }
            if (submitted != null) item(key = "submitted") { LearnerBubble(submitted) }
            if (!closed && pending == null && !s.busy) {
                item(key = "controls") { StudyOptions(s, c, p, now) }
            }
            if (closed) item {
                Text("课程归档期间只可查阅。恢复课程后可以继续学习。", style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (!closed) {
            if (s.hasSketch) Row(verticalAlignment = Alignment.CenterVertically) {
                Text("草稿将随追问发送，不计作答。", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = s::clearSketch, enabled = !s.busy) { Text("移除") }
            }
            Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = s.ask, onValueChange = { s.ask = it.take(5000) }, modifier = Modifier.weight(1f),
                    placeholder = { Text(if (pending != null) "与导师讨论，保留待答题" else "向导师提问…", maxLines = 1) },
                    maxLines = 4, shape = RoundedCornerShape(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                FilledTonalButton(
                    onClick = { s.send(StudyAction.ASK) }, enabled = (s.ask.isNotBlank() || s.hasSketch) && !s.busy
                ) { Text("提问") }
            }
        }
    }
}

@Composable
private fun StudyOptions(s: MasterySession, c: MasteryCourse, p: StudyPoint, now: Long) {
    val fresh = p.lines.isEmpty()
    val next = when {
        p.waiting || !p.progress.passed -> null
        s.reviewing -> c.due(now).firstOrNull { it.id != p.id }
        else -> c.following(p.id)
    }
    val quizLabel = when {
        p.waiting -> "继续下一题"
        fresh -> "直接做题"
        p.progress.passed -> "复习一题"
        else -> "继续做题"
    }
    val caption = when {
        p.waiting -> "要讲解此题，还是继续下一题？"
        fresh -> "这一节想怎么开始？"
        s.reviewing -> "可以在这里复习本节。"
        p.progress.passed && next == null -> "课程已全部通过。"
        p.progress.passed -> "本节已通过。"
        else -> "可以继续做题，也可以随时提问。"
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (p.progress.passed) p.progress.next?.let {
            Text(if (it <= now) "已到复习时间。" else "下次复习 · ${studyDate(it)}",
                style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        }
        Text(caption, style = MaterialTheme.typography.titleMedium)
        if (next != null && !s.reviewing && next.lines.isEmpty()) {
            Text("下一节 · ${next.name}。这一节想怎么开始？", style = MaterialTheme.typography.titleMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = { s.startNext(next, StudyAction.QUIZ) }) { Text("直接做题") }
                FilledTonalButton(onClick = { s.startNext(next, StudyAction.TEACH) }) { Text("先做讲解") }
            }
            HorizontalDivider()
        } else if (next != null) Button(onClick = { s.study(next) }, modifier = Modifier.fillMaxWidth()) {
            Text(if (s.reviewing) "下一项复习 · ${next.name}" else "下一节 · ${next.name}", maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            if (p.waiting) Button(onClick = { s.send(StudyAction.EXPLAIN) }) { Text("讲解此题") }
            FilledTonalButton(onClick = { s.send(StudyAction.QUIZ) }) { Text(quizLabel) }
            if (!p.waiting) OutlinedButton(onClick = { s.send(StudyAction.TEACH) }) {
                Text(if (fresh) "先做讲解" else "讲解本节")
            }
        }
    }
}

@Composable
internal fun StudySources(s: MasterySession, pages: List<PageLink>) {
    if (pages.isEmpty()) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically
    ) {
        Text("检索原页", style = MaterialTheme.typography.labelMedium)
        val books = pages.map { it.bookId }.distinct().size
        pages.forEach { ref ->
            val title = if (books > 1) "《${ref.title}》" else ""
            AssistChip(onClick = { s.show(ref) }, label = { Text("${title}第 ${ref.page} 页") })
        }
    }
}

@Composable
private fun QuizCard(s: MasterySession, line: StudyLine, closed: Boolean, score: Double?) {
    val quiz = line.quiz ?: return
    val choice = quiz.options.isNotEmpty()
    val editable = !closed && line.unanswered && !s.busy
    val selection = s.answers[quiz.id].orEmpty()
    var showAnswer by rememberSaveable(quiz.id) { mutableStateOf(false) }
    var void by remember(quiz.id) { mutableStateOf(false) }
    if (void) MasteryConfirmation(
        "作废这道题？",
        "题目和原有作答会保留。这道题不再计分，掌握度和复习日期将按其余有效记录重新计算。",
        "作废", { void = false }, { s.voidQuestion(quiz.id) }
    )
    OutlinedCard(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                when {
                    choice -> "单项选择"
                    else -> "计算题 · 只需填写结果"
                }, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge
            )
            RichText(quiz.prompt, Modifier.fillMaxWidth())
            if (choice) {
                quiz.options.forEachIndexed { i, option ->
                    val key = quiz.choices[i]
                    val selected = if (line.unanswered) selection == key else line.answer == key
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (selected) MaterialTheme.colorScheme.secondaryContainer
                                else MaterialTheme.colorScheme.surfaceContainerLow,
                        modifier = Modifier.fillMaxWidth().clickable(enabled = editable) { s.answers[quiz.id] = key }
                    ) {
                        Row(
                            Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            RadioButton(selected, onClick = { s.answers[quiz.id] = key }, enabled = editable)
                            Text(key, Modifier.padding(horizontal = 10.dp), fontWeight = FontWeight.SemiBold)
                            RichText(option, Modifier.weight(1f))
                        }
                    }
                }
            } else if (line.unanswered && !closed) {
                OutlinedTextField(
                    value = selection, onValueChange = { s.answers[quiz.id] = it.take(2000) },
                    label = { Text("计算结果") }, modifier = Modifier.fillMaxWidth(), enabled = editable, maxLines = 4
                )
            }
            StudySources(s, line.sources)
            when {
                line.voided -> {
                    if (line.answer.isNotEmpty()) RichText("原作答  ${line.answer}")
                    Text("题目已作废，不计分。")
                }
                line.skipped -> Text("已跳过，未计分。")
                line.unanswered && closed -> Text("尚未作答。")
                line.unanswered -> Row(
                    Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TextButton(onClick = { s.skip(quiz.id) }, enabled = editable) { Text("跳过此题") }
                    Spacer(Modifier.width(8.dp))
                    Button(onClick = { s.submit(quiz.id, selection) }, enabled = editable && selection.isNotBlank()) {
                        Text("提交")
                    }
                }
                else -> {
                    if (!choice) RichText("我的答案  ${line.answer}")
                    val result = when (line.credit) {
                        1.0 -> "正确。"
                        0.5 -> "部分正确。"
                        else -> "回答有误。"
                    }
                    val progress = if (score == null) "" else "当前进度 ${StudyMath.format(score)}/0.9。"
                    Text(result + progress, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Medium)
                    TextButton(onClick = { showAnswer = !showAnswer }) {
                        Text(if (showAnswer) "收起答案与解析" else "查看答案与解析")
                    }
                    if (showAnswer) {
                        HorizontalDivider()
                        RichText("参考答案  ${quiz.reference}\n\n${quiz.explanation}", Modifier.fillMaxWidth())
                    }
                }
            }
            if (!closed && !line.skipped && !line.voided) {
                TextButton(onClick = { void = true }, enabled = !s.busy) { Text("作废此题") }
            }
        }
    }
}
