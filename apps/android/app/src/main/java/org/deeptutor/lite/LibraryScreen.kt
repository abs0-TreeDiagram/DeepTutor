package org.deeptutor.lite

import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class LibrarySearch {
    var id by mutableStateOf("")
    var query by mutableStateOf("")
    var matches by mutableStateOf<List<Passage>>(emptyList())
    fun select(newId: String) {
        id = newId
        query = ""
        matches = emptyList()
    }
}

@Composable
fun LibraryScreen(s: TutorServices) {
    val resolver = s.context.contentResolver
    val search = remember(s) { s.retained.getOrPut("library.search") { LibrarySearch() } as LibrarySearch }
    var action by rememberSaveable { mutableStateOf("") }
    var target by rememberSaveable { mutableStateOf("") }
    val focus = LocalFocusManager.current
    val ready = !s.libraryBusy
    val importPack = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) s.libraryTask("正在校验教材并建立本地索引…") {
            val count = checkNotNull(resolver.openInputStream(uri)) { "无法读取教材包。" }.use {
                s.knowledge.importPack(it)
            }
            if (count > 0) "已导入 " + count + " 本教材。" else "所选教材已在书架上。"
        }
    }
    val exportPack = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val bookId = target
        if (uri != null) s.libraryTask("正在导出原文和解析结果…") {
            checkNotNull(resolver.openOutputStream(uri, "wt")) { "无法保存教材包。" }.use { s.knowledge.exportPack(bookId, it) }
            "教材包已保存。"
        }
    }
    val pdf = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val config = s.config
        if (uri != null) s.libraryTask("正在读取 PDF…") {
            val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            } ?: "教材.pdf"
            val book = checkNotNull(resolver.openInputStream(uri)) { "无法读取 PDF。" }.use {
                s.knowledge.parsePdf(it, name, config.minerToken, config.minerModel, s::progress)
            }
            "《" + book.title + "》已在书架上，共 " + book.pages + " 页。"
        }
    }

    fun find(book: Book) {
        val phrase = search.query.trim()
        if (phrase.isBlank() || !ready) return
        focus.clearFocus()
        s.libraryTask("正在检索《" + book.title + "》…") {
            val results = s.search(book.id, phrase, 6)
            withContext(Dispatchers.Main) { search.matches = results }
            if (results.isEmpty()) "未找到相关内容，试试其他关键词。" else "已找到 " + results.size + " 个相关页面。"
        }
    }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 820.dp).fillMaxWidth(),
            contentPadding = PaddingValues(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                PageTitle("我的教材")
                Spacer(Modifier.height(12.dp))
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(enabled = ready, onClick = { importPack.launch(arrayOf("*/*")) }) { Text("导入教材包") }
                    OutlinedButton(enabled = ready, onClick = {
                        if (s.config.minerToken.isBlank()) s.libraryStatus = "请先在设置中填写 MinerU Token。"
                        else action = "upload"
                    }) { Text("解析 PDF") }
                }
                Spacer(Modifier.height(8.dp))
                Hint("电脑导出的 .dtkb 可在本机直接检索。新 PDF 由 MinerU 在线解析，中断后重新选择原文件可复用已完成的分段。")
                if (s.libraryBusy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 12.dp))
                if (s.libraryStatus.isNotBlank()) Text(
                    s.libraryStatus, Modifier.padding(top = 10.dp),
                    color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodyMedium
                )
            }
            if (s.books.isEmpty()) item {
                Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
                    Column(Modifier.fillMaxWidth().padding(20.dp)) {
                        Text("从一本教材开始", style = MaterialTheme.typography.titleMedium)
                        Spacer(Modifier.height(6.dp))
                        Hint("导入后可以按关键词跳回教材原页，或带着这本书向导师提问。")
                    }
                }
            }
            items(s.books, key = { it.id }) { book ->
                var menu by remember { mutableStateOf(false) }
                val selected = search.id == book.id
                val vector by produceState(false, book.id, s.config, ready) {
                    if (ready) value = withContext(Dispatchers.IO) { s.vectors.present(book.id, s.config) }
                }
                OutlinedCard(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp)) {
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f).clickable { s.openPage(book.id, 1) }) {
                                Text(book.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Hint(book.pages.toString() + " 页  ·  " + if (vector) "关键词与语义检索" else "本机关键词检索")
                            }
                            Box {
                                IconButton(onClick = { menu = true }, enabled = ready) { Icon(Icons.Default.MoreVert, "更多教材操作") }
                                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                    DropdownMenuItem(text = { Text("导出教材包") }, onClick = {
                                        menu = false
                                        target = book.id
                                        exportPack.launch(book.title.replace(Regex("""[\\/:*?"<>|]"""), "_").take(80) + ".dtkb")
                                    })
                                    DropdownMenuItem(text = { Text(if (vector) "重建语义索引" else "建立语义索引") }, onClick = {
                                        menu = false
                                        if (s.config.embedding.isBlank()) s.libraryStatus = "请先在设置中填写向量模型。"
                                        else { target = book.id; action = "vector" }
                                    })
                                    DropdownMenuItem(text = { Text("清除语义索引") }, onClick = {
                                        menu = false
                                        target = book.id
                                        action = "clear"
                                    })
                                    DropdownMenuItem(text = { Text("移除教材", color = MaterialTheme.colorScheme.error) },
                                        enabled = !s.chat.busy, onClick = {
                                            menu = false
                                            target = book.id
                                            action = "remove"
                                        })
                                }
                            }
                        }
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            TextButton(onClick = { s.openPage(book.id, 1) }) { Text("读原文") }
                            TextButton(enabled = ready, onClick = { search.select(if (selected) "" else book.id) }) {
                                Text(if (selected) "收起检索" else "查书")
                            }
                            FilledTonalButton(enabled = ready && !s.chat.busy, onClick = {
                                if (s.chat.draft.isNotBlank() || s.chat.attachment != null) {
                                    target = book.id
                                    action = "ask"
                                } else {
                                    s.chat.select(0L, book.id)
                                    s.navigate(Section.Chat)
                                }
                            }) { Text("问导师") }
                        }
                        if (selected) {
                            OutlinedTextField(
                                value = search.query, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                                onValueChange = { search.query = it; search.matches = emptyList() },
                                enabled = ready, singleLine = true, label = { Text("查找概念、定理或公式") },
                                shape = RoundedCornerShape(14.dp),
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                keyboardActions = KeyboardActions(onSearch = { find(book) }),
                                trailingIcon = {
                                    IconButton(enabled = ready && search.query.isNotBlank(), onClick = { find(book) }) {
                                        Icon(Icons.Default.Search, "检索教材")
                                    }
                                }
                            )
                            if (vector) Hint("检索时会将搜索词发给所选向量模型。", Modifier.padding(top = 6.dp))
                            search.matches.forEach { result ->
                                Column(Modifier.fillMaxWidth().clickable { s.openPage(book.id, result.page) }.padding(vertical = 10.dp)) {
                                    Text("第 " + result.page + " 页", color = MaterialTheme.colorScheme.primary)
                                    Text(result.text.trim(), maxLines = 3, overflow = TextOverflow.Ellipsis,
                                        style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (action.isNotEmpty()) {
        val book = s.books.find { it.id == target }
        val cfg = s.config
        val (heading, message) = when (action) {
            "upload" -> "选择并上传 PDF" to ("选中的 PDF 将上传至 MinerU，使用 " + cfg.minerModel + " 模型解析，可能消耗解析额度。")
            "vector" -> "建立语义索引" to ("将《" + book?.title + "》逐页提取的正文发送到已配置的服务 " +
                cfg.url + "，由 " + cfg.embedding + " 计算向量。检索时也会发送搜索词，服务可能收费。")
            "clear" -> "清除语义索引" to "保留原文、解析结果和关键词检索。以后启用语义检索需要重建索引。"
            "ask" -> "新建教材对话" to "新对话会清空当前尚未发送的草稿和附件。"
            else -> "移除《" + book?.title + "》" to "本机原文和索引将被删除。历史对话和课程中的引用会暂时失效，再次导入同一 PDF 后可恢复。"
        }
        AlertDialog(onDismissRequest = { action = "" }, title = { Text(heading) }, text = { Text(message) },
            confirmButton = {
                TextButton(enabled = ready && (action == "upload" || book != null), onClick = {
                    val mode = action
                    action = ""
                    if (mode == "upload") pdf.launch(arrayOf("application/pdf"))
                    else if (book != null) when (mode) {
                        "ask" -> if (!s.chat.busy) {
                            s.chat.select(0L, book.id)
                            s.navigate(Section.Chat)
                        }
                        "vector" -> s.libraryTask("正在准备语义索引…") {
                            s.vectors.build(book, cfg, s::progress)
                            "已启用语义检索。"
                        }
                        "clear" -> s.libraryTask("正在清除索引…") {
                            s.vectors.clear(book.id)
                            "已切换到本机关键词检索。"
                        }
                        "remove" -> s.libraryTask("正在移除教材…") {
                            s.knowledge.remove(book.id)
                            s.vectors.clear(book.id)
                            withContext(Dispatchers.Main) {
                                if (search.id == book.id) search.select("")
                                if (s.page?.book == book.id) s.page = null
                                if (s.chat.book == book.id) s.chat.book = ""
                            }
                            "已移除教材。"
                        }
                    }
                }) { Text(if (action == "upload") "选择文件" else "确认") }
            },
            dismissButton = { TextButton(onClick = { action = "" }) { Text("取消") } }
        )
    }
}
