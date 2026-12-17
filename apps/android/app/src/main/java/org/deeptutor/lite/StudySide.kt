package org.deeptutor.lite

import android.graphics.Bitmap
import android.graphics.Canvas as BitmapCanvas
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*

@Composable
internal fun Reader(s: TutorServices, ref: PageRef) {
    val title = s.books.firstOrNull { it.id == ref.book }
    val count = title?.pages ?: ref.page
    var num by remember(ref) { mutableStateOf(ref.page.toString()) }
    var img by remember(ref) { mutableStateOf<ImageBitmap?>(null) }
    var issue by remember(ref) { mutableStateOf("") }
    var zoom by remember(ref) { mutableFloatStateOf(1f) }
    var offset by remember(ref) { mutableStateOf(Offset.Zero) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(ref) {
        try { img = renderPage(s.knowledge.pdf(ref.book),ref.page).asImageBitmap() }
        catch (e:Exception) { issue = "原页无法打开，请确认教材仍在书架中。" }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start=12.dp),verticalAlignment=Alignment.CenterVertically) {
            Text(title?.title ?: "教材原页", Modifier.weight(1f), maxLines=1,overflow=TextOverflow.Ellipsis)
            TextButton(onClick = { s.pad=true }) { Text("草稿") }
            IconButton(onClick={ s.page=null }) {Icon(Icons.Default.Close,"关闭原页")}
        }
        Box(Modifier.weight(1f).fillMaxWidth().clipToBounds().background(MaterialTheme.colorScheme.surfaceContainer)
            .pointerInput(ref) {
                detectTransformGestures { center, pan, factor, _ ->
                    val new = (zoom*factor).coerceIn(1f,5f)
                    val next = (offset - (center - Offset(size.width/2f,size.height/2f))) * (new/zoom) +
                        center - Offset(size.width/2f,size.height/2f) + pan
                    val dx = size.width*(new-1)/2
                    val dy = size.height*(new-1)/2
                    offset = Offset(next.x.coerceIn(-dx,dx),next.y.coerceIn(-dy,dy))
                    zoom=new
                }
            },contentAlignment=Alignment.Center) {
            when {
                issue.isNotBlank() -> Hint(issue)
                img == null -> CircularProgressIndicator()
                else -> Image(img!!,"教材第 ${ref.page} 页",Modifier.fillMaxSize().graphicsLayer {
                    scaleX=zoom; scaleY=zoom; translationX=offset.x; translationY=offset.y
                },contentScale=ContentScale.Fit)
            }
        }
        Row(Modifier.padding(horizontal=6.dp).fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,
            horizontalArrangement=Arrangement.SpaceEvenly) {
            IconButton(onClick={s.openPage(ref.book,ref.page-1)},enabled=ref.page>1) {
                Icon(Icons.Default.KeyboardArrowLeft,"上一页")
            }
            OutlinedTextField(num,{num=it.filter(Char::isDigit).take(6)},Modifier.width(82.dp),singleLine=true,
                keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Number))
            TextButton(onClick={ num.toIntOrNull()?.let { s.openPage(ref.book,it.coerceIn(1,count)) } }) {Text("跳转 / $count")}
            IconButton(onClick={s.openPage(ref.book,ref.page+1)},enabled=ref.page<count) {
                Icon(Icons.Default.KeyboardArrowRight,"下一页")
            }
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            TextButton(onClick = {zoom=1f; offset=Offset.Zero}) {Text("还原大小")}
            TextButton(enabled=img!=null && !s.chat.busy,onClick={
                scope.launch {
                    try {
                        val picture = withContext(Dispatchers.Default) { img!!.asAndroidBitmap().toJpeg() }
                        s.chat.attachment=picture
                        s.chat.book=ref.book
                        if (s.chat.draft.isBlank()) s.chat.draft="请帮我理解教材第 ${ref.page} 页的内容。"
                        s.navigate(Section.Chat); s.page=null
                    } catch(e:Exception) {s.toast("无法附上原页。")}
                }
            }) {Text("附到对话")}
        }
    }
}

private const val INK = 0xFF152C40.toInt()
private const val JADE = 0xFF007962.toInt()
private const val PAPER = 0xFFFFFFFF.toInt()
private class Stroke(val path:Path,val color:Int,val width:Float) {
    fun draw(canvas: BitmapCanvas) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).also {
            it.color=color; it.style=Paint.Style.STROKE; it.strokeWidth=width; it.strokeCap=Paint.Cap.ROUND; it.strokeJoin=Paint.Join.ROUND
        }
        canvas.drawPath(path,paint)
    }
}
private class PadState {
    val strokes = mutableStateListOf<Stroke>()
    var color by mutableIntStateOf(INK)
    var stylusOnly by mutableStateOf(false)
    var revision by mutableIntStateOf(0)
    var width by mutableFloatStateOf(0f)
    var height by mutableFloatStateOf(0f)
    fun image(): Bitmap {
        val bmp = Bitmap.createBitmap(width.toInt().coerceAtLeast(1),height.toInt().coerceAtLeast(1),Bitmap.Config.ARGB_8888)
        val canvas = BitmapCanvas(bmp)
        canvas.drawColor(PAPER)
        strokes.forEach { it.draw(canvas) }
        return bmp
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
internal fun Scratchpad(s: TutorServices) {
    val pad = remember { s.retained.getOrPut("pad") { PadState() } as PadState }
    var clearing by remember { mutableStateOf(false) }
    var attaching by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(start=12.dp), verticalAlignment=Alignment.CenterVertically) {
            Text("演算板",Modifier.weight(1f), style=MaterialTheme.typography.titleMedium)
            TextButton(onClick={ pad.stylusOnly=!pad.stylusOnly }) {Text(if(pad.stylusOnly)"仅笔书写" else "笔与手指")}
            IconButton(onClick={s.pad=false}) {Icon(Icons.Default.Close,"收起草稿")}
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal=8.dp),
            horizontalArrangement=Arrangement.spacedBy(6.dp)) {
            listOf(INK to "墨蓝",JADE to "青绿",PAPER to "擦除").forEach { (color,label) ->
                FilterChip(selected=pad.color==color,onClick={pad.color=color},label={Text(label)})
            }
            TextButton(onClick = { pad.strokes.removeLastOrNull() },enabled=pad.strokes.isNotEmpty()) {Text("撤销")}
            TextButton(onClick = { clearing=true },enabled=pad.strokes.isNotEmpty()) {Text("清空")}
            if (s.section == Section.Mastery) {
                val book = s.mastery.notebook
                TextButton(enabled = pad.strokes.isNotEmpty() && !attaching && !book.busy && !s.mastery.deleting,
                    onClick = {
                        val bmp = pad.image()
                        attaching = true
                        scope.launch {
                            try {
                                val jpeg = withContext(Dispatchers.Default) { bmp.toJpeg() }
                                if (s.section == Section.Mastery) {
                                    book.attachSketch(jpeg)
                                    s.pad = false
                                    s.page = null
                                }
                            } catch (e: CancellationException) { throw e }
                            catch (_: Exception) { s.toast("未能插入手写图，请重试。") }
                            finally { attaching = false }
                        }
                    }) { Text("插入笔记") }
            }
        }
        // Keep the original page aspect ratio when rotating or switching split-screen size.
        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f).background(Color(0xFFE0E6E1)),contentAlignment=Alignment.Center) {
            val aspect = if (pad.width > 0f && pad.height > 0f) pad.width/pad.height else maxWidth.value/maxHeight.value
            Canvas(Modifier.aspectRatio(aspect.coerceIn(0.1f,10f)).clipToBounds().background(Color.White)
                .semantics { contentDescription = "手写区域" }
                .pointerInput(pad.stylusOnly) {
                    awaitEachGesture {
                        val down=awaitFirstDown(requireUnconsumed=false)
                        if(pad.stylusOnly && down.type!=PointerType.Stylus && down.type!=PointerType.Eraser) return@awaitEachGesture
                        if (pad.width<=0f || pad.height<=0f) {
                            val scale = 1750f / maxOf(size.width,size.height).coerceAtLeast(1)
                            pad.width=size.width*scale; pad.height=size.height*scale
                        }
                        val x=pad.width/size.width
                        val y=pad.height/size.height
                        val color=if(down.type==PointerType.Eraser) PAPER else pad.color
                        val stroke=Stroke(Path(),color,if(color==PAPER) 40f else 3.5f)
                        val origin=down.position
                        stroke.path.moveTo(origin.x*x,origin.y*y)
                        stroke.path.lineTo(origin.x*x+0.01f,origin.y*y)
                        pad.strokes.add(stroke); down.consume()
                        while(true) {
                            val point=awaitPointerEvent().changes.find {it.id==down.id} ?: break
                            if (!point.pressed) break
                            for (h in point.historical) stroke.path.lineTo(h.position.x*x,h.position.y*y)
                            stroke.path.lineTo(point.position.x*x,point.position.y*y)
                            pad.revision++; point.consume()
                        }
                    }
                }) {
                if(pad.width>0f && pad.height>0f) {
                    @Suppress("UNUSED_VARIABLE") val redraw=pad.revision
                    drawIntoCanvas { canvas ->
                        val native=canvas.nativeCanvas
                        native.save(); native.scale(size.width/pad.width,size.height/pad.height)
                        pad.strokes.forEach { it.draw(native) }; native.restore()
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(8.dp),verticalAlignment=Alignment.CenterVertically) {
            val section = s.section
            val session = if (section == Section.Mastery) s.mastery else null
            val target = session?.sketchTarget
            val chatId = s.chat.current
            val available = if (session != null) target != null else !s.chat.busy
            Hint(if (session != null && target == null) "请先打开一个正在学习的知识点。"
                else "仅本次打开期间保留。附上后仍需手动发送。",Modifier.weight(1f))
            Button(enabled=available && pad.strokes.isNotEmpty() && !attaching,onClick={
                val bmp=pad.image()
                attaching=true
                scope.launch {
                    try {
                        val image=withContext(Dispatchers.Default) { bmp.toJpeg() }
                        if (s.section != section) return@launch
                        if (session != null) {
                            if (target == null || !session.attachSketch(target, image)) return@launch
                        } else {
                            if (s.chat.busy || s.chat.current != chatId) return@launch
                            s.chat.attachment=image
                            s.navigate(Section.Chat)
                        }
                        s.pad=false; s.page=null
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) {
                        s.toast("草稿未能附上，请重试。")
                    } finally { attaching=false }
                }
            }) {Text(if(s.section==Section.Mastery) "附到追问" else "附到对话")}
        }
    }
    if (clearing) AlertDialog(onDismissRequest={clearing=false},title={Text("清空演算板？")},
        confirmButton={TextButton(onClick={ pad.strokes.clear(); pad.width=0f; pad.height=0f; clearing=false }) {Text("清空")}},
        dismissButton={TextButton(onClick={clearing=false}) {Text("保留")}})
}
