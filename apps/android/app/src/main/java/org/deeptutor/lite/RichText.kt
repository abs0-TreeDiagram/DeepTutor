package org.deeptutor.lite

import android.annotation.SuppressLint
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.webkit.*
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.draw.alpha
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.ui.geometry.Rect
import android.view.ActionMode
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream

private const val ORIGIN = "https://reader.invalid/"
private val markup = Regex("""[\r\n$*_~\x60]|\\[\(\[]|^ {0,3}(?:#{1,6}\s|>|[-+]\s|\d+[.)]\s|-{3,})|\[.+?]\s*[(\[]""")
internal fun needsMarkup(text: String) = markup.containsMatchIn(text)
private val fontFile = Regex("""fonts/KaTeX_[A-Za-z0-9_-]+\.woff2""")
internal fun localMime(address: String): String? {
    if (!address.startsWith(ORIGIN)) return null
    return when (val path = address.removePrefix(ORIGIN)) {
        "katex.min.js", "marked.umd.js", "render.js", "study-marks.js" -> "application/javascript"
        "katex.min.css" -> "text/css"
        else -> if (fontFile.matches(path)) "font/woff2" else null
    }
}
private var readerTemplate: String? = null
private val pageLink = Regex("""(?:PDF\s*)?第\s*(\d{1,5})\s*页""",RegexOption.IGNORE_CASE)

internal fun referencedPages(text: String, maxPage: Int): List<Int> = pageLink.findAll(text)
    .mapNotNull { it.groupValues[1].toIntOrNull() }.filter { it in 1..maxPage }.distinct().take(10).toList()

internal fun escapeHtml(text: String): String = text.replace("&","&amp;")
    .replace("<","&lt;").replace(">","&gt;").replace("\"","&quot;")

@Composable
internal fun TutorReplyText(s: MasterySession, c: MasteryCourse, p: StudyPoint?, id: String, text: String) {
    val book = s.notebook
    val notes = remember(book.entries, c.id, id) { book.entries.filter { it.session == c.id && it.message == id } }
    val focus = book.focus?.takeIf { it.message == id && it.session == c.id }?.id
    val key = "${c.id}/$id"
    DisposableEffect(key) {
        onDispose { if (book.selection?.first == key) book.selection = null }
    }
    ReaderText(text, Modifier.fillMaxWidth(), notes, focus, onRange = { range ->
        if (range == null) {
            if (book.selection?.first == key) book.selection = null
        } else {
            book.selection = key to { book.selected(c, p, id, range) }
        }
    }) { book.selected(c, p, id, it) }
}

@Composable
fun RichText(text: String, modifier: Modifier = Modifier) = ReaderText(text, modifier)

// Lazy rows are disposed when they leave the screen. Retain only measurements,
// never a WebView, Activity, or the message itself. Width changes on split view.
internal data class ReaderSize(val width: Int, val density: Float, val font: Float, val length: Int, val hash: Int)
internal object ReaderHeights : LinkedHashMap<ReaderSize, Int>(128, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<ReaderSize, Int>) = size > 256
}

internal class ReaderView(ctx: android.content.Context) : WebView(ctx) {
    var onHeight: ((Int) -> Unit)? = null
    var painted: String? = null
    var select: ((JSONObject) -> Unit)? = null
    var onRange: ((JSONObject?) -> Unit)? = null
    private val slop = ViewConfiguration.get(ctx).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var horizontal = false
    private var selecting = false
    private var vertical = false

    // The WebView is as tall as its content. Do not let Chromium take vertical
    // swipes away from the outer list. Keep horizontal pans and long presses.
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            downX = event.x
            downY = event.y
            horizontal = false
            vertical = false
            selecting = false
        } else if (event.actionMasked == MotionEvent.ACTION_MOVE && !horizontal && !vertical) {
            val dx = kotlin.math.abs(event.x - downX)
            val dy = kotlin.math.abs(event.y - downY)
            if (event.eventTime - event.downTime >= ViewConfiguration.getLongPressTimeout()) selecting = true
            if (maxOf(dx, dy) > slop) {
                horizontal = dx > dy
                vertical = !horizontal
            }
        }
        val handled = super.dispatchTouchEvent(event)
        if (!horizontal && !selecting && event.pointerCount == 1 && !canScrollVertically(1) && !canScrollVertically(-1)) {
            parent?.requestDisallowInterceptTouchEvent(false)
        }
        return handled
    }

    fun readSelection(callback: (JSONObject?) -> Unit) {
        evaluateJavascript("globalThis.StudyMarks?.capture(document.getElementById('doc'))") { raw ->
            callback(runCatching { JSONObject(raw) }.getOrNull())
        }
    }

    override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? {
        val mode = super.startActionMode(callback, type) ?: return null
        selecting = true
        if (select != null) {
            mode.menu.add(0, android.view.View.generateViewId(), 0, "标注 / 摘录").apply {
                setShowAsAction(android.view.MenuItem.SHOW_AS_ACTION_IF_ROOM)
                setOnMenuItemClickListener {
                    readSelection { range ->
                        if (range != null) select?.invoke(range)
                        mode.finish()
                    }
                    true
                }
            }
            mode.invalidateContentRect()
        }
        return mode
    }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun ReaderText(text: String, modifier: Modifier, notes: List<StudyNote> = emptyList(),
                       focus: String? = null, onRange: ((JSONObject?) -> Unit)? = null,
                       select: ((JSONObject) -> Unit)? = null) {
    if (select == null && !needsMarkup(text)) {
        SelectionContainer { Text(text, modifier, style = MaterialTheme.typography.bodyLarge) }
        return
    }
    val dark = isSystemInDarkTheme()
    val fontSize = (16 * LocalDensity.current.fontScale).coerceIn(13f,32f)
    val assets = androidx.compose.ui.platform.LocalContext.current.assets
    val html = remember(text,dark,fontSize) {
        val template = readerTemplate ?: assets.open("reader.html").bufferedReader().use { it.readText() }
            .also { readerTemplate = it }
        template.replace("@size@",fontSize.toString()).replace("@theme@",if (dark) "dark" else "light")
            .replace("@source@",escapeHtml(text))
    }
    val bring = remember { BringIntoViewRequester() }
    val density = LocalDensity.current.density
    val scope = rememberCoroutineScope()
    val highlights = remember(notes, focus) {
        val anchors = JSONArray(notes.map { it.anchor() })
        "globalThis.StudyMarks?.paint([[document.getElementById('doc'),$anchors]]," +
            JSONObject.quote(focus.orEmpty()) + ")?.getBoundingClientRect().top"
    }
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val size = remember(constraints.maxWidth, density, fontSize, text) {
            ReaderSize(constraints.maxWidth, density, fontSize, text.length, text.hashCode())
        }
        // Width changes reflow the existing document. A new document needs a
        // new view, but the loading placeholder must never move that view.
        key(html) {
            val cached = remember { ReaderHeights[size] }
            var height by remember { mutableIntStateOf(cached ?: 45) }
            var ready by remember { mutableStateOf(false) }
            val reportHeight: (Int) -> Unit = { pixels ->
                if (pixels > 0) {
                    height = pixels.coerceIn(19, 23997) + 3
                    ReaderHeights[size] = height
                    ready = true
                }
            }
            AndroidView(
                modifier = Modifier.fillMaxWidth().height(height.dp).alpha(if (ready) 1f else 0f)
                    .bringIntoViewRequester(bring),
                factory = { ctx ->
                    ReaderView(ctx).also {
                        it.onHeight = reportHeight
                        it.select = select
                    }.apply {
                        setBackgroundColor(0)
                        settings.apply {
                            javaScriptEnabled = true
                            allowFileAccess = false; allowContentAccess = false
                            // The client below always supplies a local response, even for unknown paths.
                            // Let Chromium dispatch HTTPS-shaped asset loads to the interceptor.
                            blockNetworkImage = true
                            textZoom = 100
                            cacheMode = WebSettings.LOAD_NO_CACHE
                        }
                        isVerticalScrollBarEnabled = false
                        overScrollMode = android.view.View.OVER_SCROLL_NEVER
                        webChromeClient = object : WebChromeClient() {
                            override fun onReceivedTitle(view: WebView, title: String?) {
                                if (view !is ReaderView || view.onHeight == null) return
                                if (title?.startsWith("dt-selection-") == true) {
                                    view.readSelection { view.onRange?.invoke(it) }
                                    return
                                }
                                if (title?.startsWith("dt-") == true) {
                                    title.removePrefix("dt-").toIntOrNull()?.let { view.onHeight?.invoke(it) }
                                }
                            }
                        }
                        webViewClient = object : WebViewClient() {
                            override fun onPageFinished(view: WebView, url: String) {
                                if (view !is ReaderView || view.onHeight == null) return
                                if (view.select != null) {
                                    view.evaluateJavascript("window.studySelectionEnabled = true", null)
                                }
                                // This one-shot measurement is only a fallback. A delayed
                                // result must not replace a newer ResizeObserver height.
                                if (ready) return
                                view.evaluateJavascript("Math.ceil(document.getElementById('doc').getBoundingClientRect().height)") {
                                    value -> if (!ready) value.toIntOrNull()?.let { view.onHeight?.invoke(it) }
                                }
                            }
                            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse {
                                val address = req.url.toString()
                                val file = address.removePrefix(ORIGIN)
                                val mime = localMime(address)
                                if (mime != null) {
                                    runCatching { ctx.assets.open(file) }.getOrNull()?.let {
                                        return WebResourceResponse(mime, if (mime.startsWith("font")) null else "utf-8",it)
                                    }
                                }
                                return WebResourceResponse("text/plain","utf-8",ByteArrayInputStream(byteArrayOf()))
                            }
                        }
                        loadDataWithBaseURL(ORIGIN, html, "text/html", "utf-8", null)
                    }
                },
                onRelease = {
                    it.onHeight = null
                    it.select = null
                    it.onRange = null
                    it.destroy()
                },
                update = { web ->
                    web.onHeight = reportHeight
                    web.select = select
                    web.onRange = onRange
                    if (select != null && ready && web.painted != highlights) {
                        web.painted = highlights
                        web.evaluateJavascript(highlights) { result ->
                            val top = result.toFloatOrNull() ?: return@evaluateJavascript
                            if (focus != null && web.painted == highlights && web.onHeight != null) scope.launch {
                                withFrameNanos { }
                                bring.bringIntoView(Rect(0f, top * density, 1f, (top + 72f) * density))
                            }
                        }
                    }
                }
            )
            if (!ready) {
                val fallback = remember(text, notes) {
                    androidx.compose.ui.text.buildAnnotatedString {
                        append(text)
                        for (n in notes) {
                            if (n.style == "plain" || !text.startsWith(n.quote, n.start)) continue
                            val style = if (n.style == "underline")
                                androidx.compose.ui.text.SpanStyle(textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline)
                            else androidx.compose.ui.text.SpanStyle(background = ink(n.style).copy(alpha = 0.35f))
                            addStyle(style, n.start, n.start + n.quote.length)
                        }
                    }
                }
                Text(fallback, if (cached != null) Modifier.height(height.dp) else Modifier,
                    style = MaterialTheme.typography.bodyLarge)
            }
        }
    }
}
