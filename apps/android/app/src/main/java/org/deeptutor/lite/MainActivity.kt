package org.deeptutor.lite

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val services: TutorServices by viewModels()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) night else day) {
                Surface(Modifier.fillMaxSize()) {
                    Workspace(services)
                }
            }
        }
    }
    override fun onStart() { super.onStart(); services.visible = true }
    override fun onStop() { services.visible = false; super.onStop() }
}

internal val day = lightColorScheme(
    primary = Color(0xFF006B60), onPrimary = Color.White, primaryContainer = Color(0xFFCBF2E7),
    onPrimaryContainer = Color(0xFF00372F), secondary = Color(0xFF47645F),
    secondaryContainer = Color(0xFFDDEDE7), onSecondaryContainer = Color(0xFF153E37),
    tertiary = Color(0xFF875513), tertiaryContainer = Color(0xFFFFE6B8),
    onTertiaryContainer = Color(0xFF442A00), background = Color(0xFFF7F8F5),
    surface = Color(0xFFFCFDFA), onSurface = Color(0xFF172621), onBackground = Color(0xFF172621),
    surfaceContainer = Color(0xFFF1F4F1), surfaceContainerLow = Color(0xFFF5F7F5),
    surfaceContainerHigh = Color(0xFFEAF0EC), surfaceVariant = Color(0xFFEBF0ED),
    onSurfaceVariant = Color(0xFF455750), outlineVariant = Color(0xFFD7E0DB), outline = Color(0xFF64746E)
)
private val night = darkColorScheme(
    primary = Color(0xFF80DBCB), onPrimary = Color(0xFF003832), primaryContainer = Color(0xFF105046),
    onPrimaryContainer = Color(0xFFB3EFE0), secondary = Color(0xFFB1CFC6),
    secondaryContainer = Color(0xFF28443D), onSecondaryContainer = Color(0xFFD2F3E9),
    tertiary = Color(0xFFF4C27E), tertiaryContainer = Color(0xFF674B20),
    background = Color(0xFF111A17), surface = Color(0xFF111A17), onSurface = Color(0xFFE4EAE7),
    surfaceContainer = Color(0xFF1B2824), surfaceVariant = Color(0xFF25332F),
    onSurfaceVariant = Color(0xFFC0CDC6), outlineVariant = Color(0xFF344842)
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Workspace(s: TutorServices) {
    val holder = rememberSaveableStateHolder()
    BackHandler(enabled = s.pad || s.page != null || s.section != Section.Chat) {
        if (s.pad) s.pad = false else if (s.page != null) s.page = null else s.navigate(Section.Chat)
    }
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
        val wide = maxWidth >= 760.dp
        val split = maxWidth >= 945.dp
        val panel = s.page != null || s.pad
        val target = s.sideTarget()
        val notesOpen = s.section == Section.Mastery && s.mastery.notebook.open
        val side = s.side.opened?.takeIf { it.key == target && !panel && !notesOpen }
        LaunchedEffect(target) {
            if (s.side.opened?.key != target) s.side.hide()
        }
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.weight(1f)) {
                if (wide) {
                    NavigationRail(containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        header = {
                            Spacer(Modifier.height(10.dp))
                            Text("DT",fontSize = 21.sp,fontWeight = FontWeight.ExtraBold,color=MaterialTheme.colorScheme.primary)
                            Spacer(Modifier.height(12.dp))
                        }) {
                        for (dest in Section.entries) {
                            NavigationRailItem(selected = s.section == dest, onClick = { s.navigate(dest) },
                                icon = { RailGlyph(dest) }, label = { Text(dest.label) })
                        }
                    }
                }
                Box(Modifier.weight(1f).fillMaxHeight()) {
                    Row(Modifier.fillMaxSize()) {
                        if (panel && split) {
                            Box(Modifier.weight(0.96f).fillMaxHeight()) { StudySide(s) }
                            VerticalDivider()
                        }
                        Column(Modifier.weight(1.04f).fillMaxHeight()) {
                            if (s.section == Section.Chat || s.section == Section.Mastery) {
                                WorkspaceBar(s, if (side == null && !panel && !notesOpen) target else null)
                                HorizontalDivider()
                            }
                            Box(Modifier.weight(1f).fillMaxWidth()) {
                                holder.SaveableStateProvider(s.section.name) {
                                    when (s.section) {
                                        Section.Chat -> ChatScreen(s)
                                        Section.Library -> LibraryScreen(s)
                                        Section.Mastery -> MasteryScreen(s)
                                        Section.Memory -> MemoryScreen(s)
                                        Section.Settings -> SettingsScreen(s)
                                    }
                                }
                            }
                        }
                        if (split && side != null) key(side.key) {
                            VerticalDivider()
                            SideChatPanel(s, side, Modifier.width(400.dp).fillMaxHeight())
                        }
                    }
                    if (panel && !split) Surface(Modifier.fillMaxSize()) { StudySide(s) }
                    if (!split && side != null) key(side.key) {
                        SideChatPanel(s, side, Modifier.fillMaxSize())
                    }
                    BackHandler(enabled = side != null) { s.side.hide() }
                }
            }
            if (!wide && !panel && side == null && !WindowInsets.isImeVisible) {
                NavigationBar(windowInsets = WindowInsets(0)) {
                    for (dest in Section.entries) NavigationBarItem(s.section == dest, { s.navigate(dest) },
                        { RailGlyph(dest) },label = { Text(dest.label,maxLines=1) })
                }
            }
        }
    }
}

@Composable
private fun WorkspaceBar(s: TutorServices, target: SideTarget?) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (s.section == Section.Chat) "DeepTutor" else "精通之路",
            fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                if (target != null) {
                    TextButton(onClick = { s.side.show(target) }) { Text("侧边对话") }
                }
                if (s.section == Section.Mastery && !s.mastery.creating) {
                    val book = s.mastery.notebook
                    book.selection?.let { (_, select) ->
                        FilledTonalButton(onClick = select) { Text("标注选段") }
                    }
                    TextButton(onClick = {
                        s.side.hide()
                        if (book.open) book.close() else book.show()
                    }) {
                        Text(if (book.open) "收起笔记" else if (s.mastery.course == null) "全部笔记" else "笔记")
                    }
                }
                if (s.page != null && s.pad) TextButton(onClick = { s.pad = false }) { Text("原页") }
                TextButton(onClick = { s.side.hide(); s.pad = !s.pad }) {
                    Icon(Icons.Default.Edit, null, Modifier.size(18.dp))
                    Text(if (s.pad) " 收起" else " 草稿")
                }
            }
        }
    }
}

@Composable
private fun StudySide(s: TutorServices) {
    if (s.pad) Scratchpad(s)
    else s.page?.let { Reader(s,it) }
}

@Composable
internal fun PageTitle(text: String) {
    Text(text, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
}
@Composable
internal fun Hint(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, style=MaterialTheme.typography.bodyMedium, color=MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun SettingsScreen(s: TutorServices) {
    var cfg by remember { mutableStateOf(s.config) }
    var message by remember { mutableStateOf("") }
    var testing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val notifyRequest = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        s.notify = it
        s.settings.prefs.edit().putBoolean("notify", it).apply()
    }
    Box(Modifier.fillMaxSize(),contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 710.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            PageTitle("模型与服务")
            Hint("填写兼容 OpenAI 对话接口的服务地址。密钥仅保存在本机，教材和记忆导出不含密钥。")
            ConfigInput("接口地址",cfg.url) { cfg = cfg.copy(url = it, key = if (cfg.url == it) cfg.key else "") }
            ConfigInput("模型名称",cfg.model) { cfg = cfg.copy(model = it) }
            ConfigInput("API 密钥",cfg.key,true) { cfg = cfg.copy(key = it) }
            ConfigInput("向量模型（可选）",cfg.embedding) { cfg = cfg.copy(embedding = it) }
            Hint("更改地址后请重新输入密钥。只有主动建立语义索引时才向该接口发送教材正文用于计算向量。")
            HorizontalDivider()
            Text("MinerU 在线解析",style=MaterialTheme.typography.titleMedium)
            ConfigInput("MinerU Token",cfg.minerToken,true) { cfg = cfg.copy(minerToken = it) }
            Row(horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                listOf("pipeline","vlm").forEach { mode ->
                    FilterChip(selected = cfg.minerModel==mode, onClick={ cfg = cfg.copy(minerModel=mode) },
                        label={ Text(mode) })
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = {
                    try { s.save(cfg); message = "设置已保存。" }
                    catch (e: Exception) { message = readableError(e) }
                }) { Text("保存设置") }
                OutlinedButton(enabled = !testing, onClick = {
                    testing = true; message = "正在发送一条简短测试消息…"
                    scope.launch {
                        try {
                            val answer = s.api.send(cfg,listOf(Message("user","请只回答 OK。")))
                            message = "已收到回复　" + answer.take(48)
                        } catch (e: Exception) { message = readableError(e) }
                        finally { testing = false }
                    }
                }) { Text("测试连接") }
            }
            if (message.isNotEmpty()) Text(message, color=MaterialTheme.colorScheme.primary)
            HorizontalDivider()
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("后台传输与学习通知",style = MaterialTheme.typography.titleMedium)
                    Hint("生成和处理教材时显示常驻通知，完成后提醒。系统若结束进程，生成会中断。")
                }
                Switch(s.notify, { on ->
                    if (on && Build.VERSION.SDK_INT >= 33) notifyRequest.launch(Manifest.permission.POST_NOTIFICATIONS)
                    else { s.notify = on; s.settings.prefs.edit().putBoolean("notify",on).apply() }
                })
            }
            Hint("DeepTutor Lite  ·  0.4.1    课程与对话独立保存在平板上。")
            Spacer(Modifier.height(30.dp))
        }
    }
}

@Composable
private fun ConfigInput(label: String, value: String, secret: Boolean=false, change: (String)->Unit) {
    var visible by remember { mutableStateOf(false) }
    OutlinedTextField(value = value,onValueChange = { change(it.trim()) },label = { Text(label) },
        singleLine = true, modifier = Modifier.fillMaxWidth(),shape=RoundedCornerShape(14.dp),
        visualTransformation = if (secret && !visible) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = if(secret) KeyboardType.Password else KeyboardType.Uri),
        trailingIcon = if (secret) {{ TextButton(onClick={ visible = !visible }) { Text(if(visible)"隐藏" else "显示") } }} else null)
}
