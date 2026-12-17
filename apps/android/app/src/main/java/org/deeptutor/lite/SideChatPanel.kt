package org.deeptutor.lite

import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

internal fun TutorServices.sideTarget(): SideTarget? = when (section) {
    Section.Chat -> chat.current.takeIf { it > 0 && chat.chats.any { c -> c.id == it } }?.let(SideTarget::chat)
    Section.Mastery -> mastery.course?.takeUnless { mastery.creating }?.let {
        SideTarget(it.id, mastery.point?.id.orEmpty())
    }
    else -> null
}

private fun TutorServices.sideTitle(): String = if (section == Section.Chat) {
    chat.chats.find { it.id == chat.current }?.title.orEmpty()
} else mastery.point?.name ?: "大纲 · ${mastery.course?.title.orEmpty()}"

// Read anew on every send (including retries), never at composition time.
internal fun TutorServices.askSide(thread: SideThread, retry: Boolean = false) {
    if (side.opened !== thread || sideTarget() != thread.key) return
    val context = if (section == Section.Chat) chatContext(chat.current, sideTitle(), chat.turns)
        else studyContext(mastery.course ?: return, mastery.point, mastery.pendingText)
    thread.ask(context, retry)
}

@Composable
internal fun SideChatPanel(s: TutorServices, thread: SideThread, modifier: Modifier) {
    var confirm by remember { mutableStateOf(false) }
    val pending = thread.pending
    val history = thread.history
    val list = rememberLazyListState()
    val dragging by list.interactionSource.collectIsDraggedAsState()
    var follow by remember { mutableStateOf(true) }
    LaunchedEffect(dragging) { if (dragging) follow = false }
    LaunchedEffect(history.size, pending != null, thread.generating) {
        if (pending != null && thread.generating) follow = true
        if (follow && !dragging) {
            if (pending != null) list.scrollToItem(history.size * 2)
            else if (history.isNotEmpty()) list.scrollToItem(history.size * 2 - 1)
        }
    }
    Surface(modifier, color = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("侧边对话", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold)
                if (history.isNotEmpty() || pending != null || !thread.ready && !thread.busy) {
                    TextButton(onClick = { confirm = true }, enabled = !thread.busy) { Text("清空") }
                }
                IconButton(onClick = s.side::hide) { Icon(Icons.Default.Close, "收起侧边对话") }
            }
            Text(s.sideTitle(), style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(6.dp))
            Hint("每次追问会参考主对话的近期文字。这里的问答单独保存，不影响主对话、进度和记忆。")
            Spacer(Modifier.height(10.dp))
            HorizontalDivider()
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list,
                contentPadding = PaddingValues(vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (thread.ready && history.isEmpty() && pending == null) item {
                    Hint("可以直接问「刚才那一步是怎么得到的？」也可以粘贴原文，指定想讨论的段落。")
                }
                items(history.size * 2) { index ->
                    val pair = history[index / 2]
                    if (index % 2 == 0) LearnerBubble(pair.question)
                    else RichText(pair.reply, Modifier.fillMaxWidth())
                }
                if (pending != null) {
                    item { LearnerBubble(pending.question) }
                    item {
                        if (thread.generating) {
                            if (pending.reply.isEmpty()) Hint("正在等待回复…")
                            else SelectionContainer { Text(pending.reply) }
                        } else if (pending.reply.isNotBlank()) RichText(pending.reply, Modifier.fillMaxWidth())
                    }
                }
            }
            if (thread.error.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically) {
                Text(thread.error, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error, maxLines = 4, overflow = TextOverflow.Ellipsis)
                if (!thread.ready || pending != null) TextButton(
                    onClick = { if (thread.ready) s.askSide(thread, true) else thread.load() },
                    enabled = !thread.busy
                ) { Text("重试") }
            }
            Row(Modifier.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(thread.draft, { thread.draft = it.take(5000) }, Modifier.weight(1f),
                    placeholder = { Text("在侧边追问…", maxLines = 1) }, maxLines = 4,
                    shape = RoundedCornerShape(18.dp))
                Spacer(Modifier.width(8.dp))
                if (thread.generating) TextButton(onClick = thread::stop) { Text("停止") }
                else FilledIconButton(onClick = { s.askSide(thread) },
                    enabled = thread.ready && !thread.busy && thread.draft.isNotBlank()) {
                    Icon(Icons.AutoMirrored.Filled.Send, "发送侧边提问")
                }
            }
        }
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("清空这段侧边对话？") },
        text = { Text("当前侧边问答将永久删除。主对话和其他侧边对话会保留。") },
        confirmButton = { TextButton(onClick = { confirm = false; thread.clear() }) { Text("确认清空") } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("取消") } }
    )
}
