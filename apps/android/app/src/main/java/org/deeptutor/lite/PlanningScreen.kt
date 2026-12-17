package org.deeptutor.lite

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
internal fun ModeBar(s: MasterySession, c: MasteryCourse, now: Long) {
    val reviews = c.due(now).size
    var defer by remember(s.pointId) { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically
    ) {
        FilterChip(s.revising, { s.startPlanning() },
            { Text(if (c.revision != null) "查看修订" else "商议大纲") }, enabled = !s.busy)
        FilterChip(!s.revising && !s.reviewing, { s.showList(false) }, { Text("学习") }, enabled = !s.busy)
        FilterChip(!s.revising && s.reviewing, { s.showList(true) },
            { Text(if (reviews == 0) "复习" else "复习 · $reviews 到期") }, enabled = !s.busy)
        if (s.point?.progress?.passed == false) {
            TextButton(onClick = { defer = true }, enabled = !s.busy) { Text("推迟本节") }
        }
    }
    if (defer) MasteryConfirmation(
        "稍后再学这一节？",
        if (s.point?.pending != null) "当前待答题会关闭，不计分。你可以从课程大纲重新打开这一节。"
        else "保留原有成绩，先学习其他知识点。你可以随时从大纲返回。",
        "推迟", { defer = false }, s::defer
    )
}

@Composable
internal fun PlanningScreen(s: MasterySession, c: MasteryCourse, now: Long, wide: Boolean) {
    Column(Modifier.fillMaxSize()) {
        PlanningContent(s, c, now, wide)
    }
}

@Composable
private fun ColumnScope.PlanningContent(s: MasterySession, c: MasteryCourse, now: Long, wide: Boolean) {
    var seePlan by rememberSaveable(c.id) { mutableStateOf(c.points.isNotEmpty() && c.planning.isEmpty()) }
    LaunchedEffect(s.notebook.focus) { if (s.notebook.focus?.planIndex() != null) seePlan = false }
    val showAccept = !c.archived && c.points.isNotEmpty() && (!c.confirmed || c.revision != null)
    if (!wide) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            FilterChip(!seePlan, { seePlan = false }, { Text("与导师商议") })
            FilterChip(seePlan, { seePlan = true }, {
                Text(when {
                    c.revision != null -> "修订预览"
                    c.points.isEmpty() -> "目标与教材"
                    else -> "查看大纲"
                })
            })
        }
    }
    Row(Modifier.fillMaxWidth().weight(1f)) {
        if (wide || seePlan) {
            Column(Modifier.weight(0.92f).fillMaxHeight().padding(end = if (wide) 14.dp else 0.dp)) {
                Box(Modifier.weight(1f)) { Outline(s, c, now) }
                if (showAccept) {
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (c.confirmed) TextButton(onClick = s::discardPlan, enabled = !s.busy) { Text("保留原大纲") }
                        Button(onClick = s::acceptPlan, enabled = !s.busy, modifier = Modifier.weight(1f)) {
                            Text(if (c.confirmed) "应用修订" else "确认大纲")
                        }
                    }
                }
            }
        }
        if (wide) VerticalDivider()
        if (wide || !seePlan) {
            Column(Modifier.weight(1.08f).fillMaxHeight().padding(start = if (wide) 18.dp else 0.dp)) {
                PlanConversation(s, c, wide)
            }
        }
    }
}

@Composable
private fun ColumnScope.PlanConversation(s: MasterySession, c: MasteryCourse, wide: Boolean) {
    val messages = c.planning
    val list = rememberLazyListState()
    val empty = c.points.isEmpty()
    val opening = messages.isEmpty() && empty
    var previous by rememberSaveable(c.id) { mutableIntStateOf(-1) }
    val focus = s.notebook.focus
    val submitted = s.pendingText
    LaunchedEffect(messages.size, focus, submitted) {
        val index = focus?.planIndex()
        if (submitted != null) {
            list.scrollToItem(messages.size + 1)
        } else if (index != null && index in messages.indices) {
            list.scrollToItem(index + 1)
            previous = messages.size
            kotlinx.coroutines.delay(2500)
            if (s.notebook.focus == focus) s.notebook.focus = null
        } else if (messages.isNotEmpty() && previous != messages.size) list.scrollToItem(messages.size)
        previous = messages.size
    }
    LazyColumn(
        state = list, modifier = Modifier.fillMaxWidth().weight(1f),
        verticalArrangement = Arrangement.spacedBy(14.dp),
        contentPadding = PaddingValues(vertical = 12.dp)
    ) {
        item {
            if (wide) {
                Text("与导师商议", style = MaterialTheme.typography.titleLarge)
                Spacer(Modifier.height(6.dp))
            }
            Hint(when {
                c.confirmed -> "可以改顺序、调整题量或补充内容。确认修订前仍按原大纲学习。"
                empty -> "可以先讨论学到什么程度，也可以直接拟定大纲。"
                else -> "继续追问或提出调整意见，满意后再确认大纲。"
            })
            if (c.goal.isNotBlank()) {
                Spacer(Modifier.height(10.dp))
                LearnerBubble(c.goal)
            }
        }
        itemsIndexed(messages) { i, message ->
            if (message.learner) LearnerBubble(message.text)
            else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("导师", style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                TutorReplyText(s, c, null, "plan-$i", message.text)
                StudySources(s, message.sources)
                if (!c.archived && i == messages.lastIndex && message.choices.isNotEmpty()) {
                    message.choices.forEach { choice ->
                        OutlinedButton(enabled = !s.busy, onClick = {
                            s.planInput = listOf(s.planInput.trim(), choice).filter { it.isNotEmpty() }.joinToString("\n")
                        }) { Text(choice) }
                    }
                    Hint("点选后可继续补充，也可以直接输入。")
                }
            }
        }
        if (submitted != null) item { LearnerBubble(submitted) }
        if (messages.isEmpty() && !s.busy) item {
            val starters = when {
                empty -> listOf("我想先讨论要学到什么程度。")
                else -> listOf("为什么按这个顺序安排？", "时间有限，哪些部分可以精简？")
            }
            starters.forEach { example ->
                OutlinedButton(onClick = { s.planInput = example }, enabled = s.planInput.isBlank()) { Text(example) }
            }
        }
    }
    if (c.archived) return
    if (empty) Row(Modifier.horizontalScroll(rememberScrollState())) {
        if (opening && !s.busy) TextButton(onClick = { s.discuss() }) { Text("请导师先了解需求") }
        TextButton(onClick = { s.discuss(direct = true) }, enabled = !s.busy) {
            Text(if (s.planInput.isBlank() && !opening) "跳过补充，直接拟定" else "按现有信息拟定")
        }
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = s.planInput, onValueChange = { s.planInput = it },
            modifier = Modifier.weight(1f), maxLines = 5, shape = RoundedCornerShape(18.dp),
            placeholder = { Text(if (empty) "说明基础、目标或范围…" else "讨论大纲或提出修改意见…", maxLines = 1) }
        )
        FilledTonalButton(enabled = !s.busy && s.planInput.isNotBlank(), onClick = { s.discuss() }) { Text("发送") }
    }
}

@Composable
internal fun LearnerBubble(text: String) {
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(14.dp)) {
            RichText(text, Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
        }
    }
}
