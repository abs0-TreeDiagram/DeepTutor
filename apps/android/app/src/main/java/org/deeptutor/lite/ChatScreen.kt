package org.deeptutor.lite

import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.*
import java.io.File

@Composable
fun ChatScreen(s: TutorServices) {
    val c = s.chat
    val scope = rememberCoroutineScope()
    var history by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var bookMenu by remember { mutableStateOf(false) }
    var remembering by remember { mutableStateOf<String?>(null) }
    val book = s.books.firstOrNull { it.id == c.book }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) s.scope.launch {
            try { c.attachment = readPhoto(s.context,uri) } catch (_:Exception) { c.error = "无法读取图片。" }
        }
    }
    val list = rememberLazyListState()
    var follow by remember(c.current) { mutableStateOf(true) }
    // Stop following before the next streamed chunk can move the list.
    val reading = remember(c.current) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y != 0f) follow = false
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(c.current,c.turns.size,c.turns.lastOrNull()?.text?.length,c.busy) {
        if (c.turns.isNotEmpty() && follow) list.scrollToItem(c.turns.lastIndex,100000)
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal=6.dp),verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { history = true },enabled = !c.busy) { Icon(Icons.Default.Menu,"历史对话") }
            Text(c.chats.firstOrNull { it.id == c.current }?.title ?: "新对话",Modifier.weight(1f),
                style = MaterialTheme.typography.titleSmall,maxLines=1,overflow=TextOverflow.Ellipsis)
            Box {
                TextButton(onClick = { bookMenu = true }, enabled = !c.busy) {
                    Text(book?.title ?: if(c.book.isNotBlank()) "教材已移除" else "选教材",Modifier.widthIn(max=140.dp),
                        maxLines=1,overflow=TextOverflow.Ellipsis)
                    Icon(Icons.Default.ArrowDropDown,null)
                }
                DropdownMenu(bookMenu,onDismissRequest = { bookMenu = false }) {
                    DropdownMenuItem(text={ Text("不引用教材") },onClick = { c.book=""; bookMenu=false })
                    s.books.forEach { b ->
                        DropdownMenuItem(text = {Text(b.title,maxLines=2)},onClick = {c.book=b.id; bookMenu=false})
                    }
                    DropdownMenuItem(text={Text("管理教材")},onClick={ bookMenu=false; s.navigate(Section.Library) })
                }
            }
            IconButton(onClick = { c.select(0) }, enabled = !c.busy) { Icon(Icons.Default.Add,"新建对话") }
        }
        Box(Modifier.weight(1f)) {
            if (c.turns.isEmpty()) {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 28.dp,vertical = 18.dp),
                    verticalArrangement = Arrangement.Center, horizontalAlignment=Alignment.CenterHorizontally) {
                    LearningArt()
                    Spacer(Modifier.height(17.dp))
                    Text("今天想弄清什么？",fontSize=25.sp,fontWeight=FontWeight.SemiBold)
                    Spacer(Modifier.height(14.dp))
                    if (s.config.model.isBlank()) {
                        Hint("先接入你的模型服务，再开始学习。")
                        Spacer(Modifier.height(16.dp))
                        Button(onClick = {s.navigate(Section.Settings)}) { Text("设置模型") }
                    } else if(book != null) {
                        Hint("提问时会从《${book.title}》中查找相关内容。")
                        OutlinedButton(onClick = { s.openPage(book.id,1) }) { Text("打开教材") }
                    } else {
                        Hint("可以直接提问，或选取一页教材、一张手写草稿。")
                        Spacer(Modifier.height(14.dp))
                        OutlinedButton(onClick={ s.pad=true }) { Text("打开演算板") }
                    }
                }
            } else {
                LazyColumn(state=list,modifier = Modifier.fillMaxSize().nestedScroll(reading),
                    contentPadding=PaddingValues(horizontal=18.dp,vertical=10.dp),
                    verticalArrangement=Arrangement.spacedBy(15.dp)) {
                    items(c.turns,key={ it.id }) { row ->
                        ChatBubble(s,row,s.books.firstOrNull { it.id == row.bookId },remember={ remembering = it })
                    }
                }
                if (!follow && list.canScrollForward) {
                    FilledTonalIconButton(modifier = Modifier.align(Alignment.BottomEnd).padding(10.dp),onClick = {
                        follow=true; scope.launch { list.scrollToItem(c.turns.lastIndex,100000) }
                    }) { Icon(Icons.Default.ArrowDropDown,"跳至最新消息") }
                }
            }
        }
        if (c.error.isNotBlank()) Text(c.error,Modifier.padding(horizontal=15.dp),maxLines=3,
            color=MaterialTheme.colorScheme.error, style=MaterialTheme.typography.bodySmall)
        if (c.turns.lastOrNull()?.role == "assistant" && !c.busy) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start=4.dp),verticalAlignment=Alignment.CenterVertically) {
                TextButton(onClick = { follow=true; c.send(retry=true) }) { Text("重新生成") }
                if(book != null) TextButton(onClick = { s.openPage(book.id,1) }) { Text("查阅教材") }
            }
        }
        Surface(Modifier.fillMaxWidth().padding(horizontal=10.dp,vertical=6.dp),
            shape=RoundedCornerShape(22.dp),color=MaterialTheme.colorScheme.surfaceContainer) {
            Column {
                c.attachment?.let { shot ->
                    Row(Modifier.padding(start=12.dp),verticalAlignment=Alignment.CenterVertically) {
                        val bmp = remember(shot) { BitmapFactory.decodeByteArray(shot,0,shot.size)?.asImageBitmap() }
                        if (bmp!=null) Image(bmp,"附件",Modifier.size(60.dp))
                        Hint("本次和随后两次追问可向对话模型提供这张图。", Modifier.weight(1f).padding(8.dp))
                        IconButton(onClick={ c.attachment=null }) { Icon(Icons.Default.Close,"移除附件") }
                    }
                }
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Box {
                        IconButton(onClick={ menu=true }) { Icon(Icons.Default.Add,"附件与记忆") }
                        DropdownMenu(menu,onDismissRequest={ menu=false }) {
                            DropdownMenuItem(text = {Text("添加图片")},onClick = { menu=false; photo.launch("image/*") })
                            DropdownMenuItem(text = {Text("手写草稿")},onClick = { menu=false; s.pad=true })
                            DropdownMenuItem(text = {Text("记住偏好")},onClick = { menu=false; remembering=c.draft })
                        }
                    }
                    TextField(c.draft, { c.draft=it },Modifier.weight(1f),
                        maxLines=5,placeholder = { Text(if (c.busy) "可以先写下一问" else "输入问题…") },
                        colors=TextFieldDefaults.colors(focusedContainerColor=ColorClear,unfocusedContainerColor=ColorClear,
                            focusedIndicatorColor=ColorClear,unfocusedIndicatorColor=ColorClear))
                    if (c.busy) IconButton(onClick = { c.stop() }) {Icon(Icons.Default.Close,"停止生成")}
                    else FilledIconButton(onClick = {
                        val pref = preferenceCommand(c.draft)
                        if (pref != null && c.attachment == null) remembering=pref
                        else { follow=true; c.send() }
                    },enabled = c.draft.isNotBlank() || c.attachment!=null) { Icon(Icons.Default.Send,"发送") }
                    Spacer(Modifier.width(5.dp))
                }
            }
        }
    }
    if (history) HistoryDialog(c) { history=false }
    remembering?.let { original ->
        var pref by remember(original) { mutableStateOf(original) }
        AlertDialog(onDismissRequest={ remembering=null },title={Text("长期记住这条偏好？")},
            text={
                Column {
                    Hint("适用于不同课程。仅针对当前课程的要求可直接发给导师。")
                    OutlinedTextField(pref,{pref=it},modifier=Modifier.fillMaxWidth(),maxLines=5)
                }
            },confirmButton={ TextButton(enabled=pref.isNotBlank(),onClick = {
                try {
                    val saved = s.memories.rememberPreference(pref.trim().replace(Regex("\\s+")," "))
                    s.toast(if (saved) "已保存到长期记忆。" else "已有相同偏好。")
                    if (c.draft == original || preferenceCommand(c.draft) == original) c.draft=""
                    remembering=null
                } catch (e:Exception) { s.toast(readableError(e)) }
            }) {Text("记住")} },
            dismissButton={ TextButton(onClick = { remembering=null }) {Text("取消")} })
    }
}

private val ColorClear = androidx.compose.ui.graphics.Color.Transparent

internal fun preferenceCommand(message: String): String? =
    Regex("""^(?:/记住\s+|/remember\s+|请(?:长期)?记住[，,：: ]+)(.+)$""",setOf(RegexOption.IGNORE_CASE,RegexOption.DOT_MATCHES_ALL))
        .matchEntire(message.trim())?.groupValues?.get(1)?.trim()?.takeIf { it.isNotEmpty() }

@Composable
private fun ChatBubble(s: TutorServices, row:Turn, book:Book?, remember:(String)->Unit) {
    val clipboard = LocalClipboardManager.current
    val self = row.role == "user"
    Column(modifier=Modifier.fillMaxWidth(),horizontalAlignment = if (self) Alignment.End else Alignment.Start) {
        Surface(shape=RoundedCornerShape(16.dp),color = if(self) MaterialTheme.colorScheme.secondaryContainer else ColorClear) {
            Column(Modifier.padding(if(self) 13.dp else 0.dp)) {
                if (row.picture.isNotEmpty()) {
                    val bmp by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null,row.picture) {
                        value = withContext(Dispatchers.IO) {
                            BitmapFactory.decodeFile(File(s.context.filesDir,row.picture).path,
                                BitmapFactory.Options().apply { inSampleSize=2 })?.asImageBitmap()
                        }
                    }
                    bmp?.let { Image(it,"已发送图片",Modifier.heightIn(max=240.dp)) }
                }
                if (row.state == "streaming" && row.text.isEmpty()) Hint(s.chat.status)
                else if (row.state == "streaming" || self) SelectionContainer { Text(row.text,lineHeight=25.sp) }
                else RichText(row.text)
                if (row.state=="interrupted") Hint("这次回复未完成。")
                if (row.state=="stopped") Hint("已停止。")
            }
        }
        if (row.state != "streaming" && row.text.isNotBlank()) {
            Row(Modifier.horizontalScroll(rememberScrollState()),verticalAlignment=Alignment.CenterVertically) {
                TextButton(onClick={clipboard.setText(AnnotatedString(row.text))}) {Text("复制")}
                if(self) TextButton(onClick={ remember(row.text) }) {Text("记为偏好")}
                if (!self && book!=null) for (n in referencedPages(row.text,book.pages)) {
                    TextButton(onClick={ s.openPage(book.id,n) }) {Text("第 $n 页 ↗")}
                }
            }
        }
    }
}

@Composable
private fun HistoryDialog(c: ChatSession, close: () -> Unit) {
    var removing by remember { mutableStateOf<Chat?>(null) }
    Dialog(onDismissRequest=close) {
        Surface(shape=RoundedCornerShape(24.dp)) {
            Column(Modifier.padding(18.dp).fillMaxWidth()) {
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Text("历史对话",Modifier.weight(1f),style=MaterialTheme.typography.titleLarge)
                    IconButton(onClick=close) { Icon(Icons.Default.Close,"关闭") }
                }
                if (c.chats.isEmpty()) Hint("还没有对话记录。")
                LazyColumn(Modifier.heightIn(max=480.dp)) {
                    items(c.chats,key={it.id}) { chat ->
                        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                            Text(chat.title,Modifier.weight(1f).clickable { c.select(chat.id); close() }.padding(vertical=14.dp),
                                maxLines=2,overflow=TextOverflow.Ellipsis)
                            IconButton(onClick = { removing=chat }) {Icon(Icons.Default.Delete,"删除对话")}
                        }
                    }
                }
            }
        }
    }
    removing?.let { chat ->
        AlertDialog(onDismissRequest={removing=null},title={Text("删除这段对话？")},text={Text("「${chat.title}」和对应的侧边对话将一起删除。")},
            confirmButton={TextButton(onClick={ c.erase(chat.id); removing=null; close() }) {Text("删除")}},
            dismissButton={TextButton(onClick={removing=null}) {Text("取消")}})
    }
}
