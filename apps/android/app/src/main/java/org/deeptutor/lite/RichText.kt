package org.deeptutor.lite

import android.annotation.SuppressLint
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

private class ReaderView(ctx: android.content.Context) : WebView(ctx) {
    var painted: String? = null
    var select: ((JSONObject) -> Unit)? = null
    var onRange: ((JSONObject?) -> Unit)? = null

    fun readSelection(callback: (JSONObject?) -> Unit) {
        evaluateJavascript("globalThis.StudyMarks?.capture(document.getElementById('doc'))") { raw ->
            callback(runCatching { JSONObject(raw) }.getOrNull())
        }
    }

    override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? {
        val mode = super.startActionMode(callback, type) ?: return null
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
    // The WebChromeClient lives as long as its WebView, across content changes.
    var height by remember { mutableIntStateOf(45) }
    val assets = androidx.compose.ui.platform.LocalContext.current.assets
    val html = remember(text,dark,fontSize) {
        val template = readerTemplate ?: assets.open("reader.html").bufferedReader().use { it.readText() }
            .also { readerTemplate = it }
        template.replace("@size@",fontSize.toString()).replace("@theme@",if (dark) "dark" else "light")
            .replace("@source@",escapeHtml(text))
    }
    var ready by remember { mutableStateOf(false) }
    val bring = remember { BringIntoViewRequester() }
    val density = LocalDensity.current.density
    val scope = rememberCoroutineScope()
    val highlights = remember(notes, focus) {
        val anchors = JSONArray(notes.map { it.anchor() })
        "globalThis.StudyMarks?.paint([[document.getElementById('doc'),$anchors]]," +
            JSONObject.quote(focus.orEmpty()) + ")?.getBoundingClientRect().top"
    }
    Box(modifier.fillMaxWidth()) {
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
        Text(fallback, style = MaterialTheme.typography.bodyLarge)
    }
    AndroidView(
        modifier = Modifier.fillMaxWidth().height(height.dp).alpha(if (ready) 1f else 0f)
            .bringIntoViewRequester(bring),
        factory = { ctx ->
            ReaderView(ctx).apply {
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
                webChromeClient = object : WebChromeClient() {
                    override fun onReceivedTitle(view: WebView, title: String?) {
                        if (title?.startsWith("dt-selection-") == true && view is ReaderView) {
                            view.readSelection { view.onRange?.invoke(it) }
                            return
                        }
                        title?.removePrefix("dt-")?.toIntOrNull()?.let { height = (it+3).coerceIn(22,24000) }
                    }
                }
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) {
                        if (view is ReaderView && view.select != null) {
                            view.evaluateJavascript("window.studySelectionEnabled = true", null)
                        }
                        // Also measure the original text if a device cannot run the renderer.
                        view.evaluateJavascript("Math.ceil(document.getElementById('doc').getBoundingClientRect().height)") {
                            value -> value.toIntOrNull()?.let { height = (it + 3).coerceIn(22, 24000) }
                            ready = true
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
            }
        },
        onRelease = { it.select = null; it.onRange = null; it.destroy() },
        update = { web ->
            web.select = select
            web.onRange = onRange
            if (web.tag != html) {
                ready = false
                web.tag = html
                web.painted = null
                web.loadDataWithBaseURL(ORIGIN,html,"text/html","utf-8",null)
            } else if (select != null && ready && web.painted != highlights) {
                web.painted = highlights
                web.evaluateJavascript(highlights) { result ->
                    val top = result.toFloatOrNull() ?: return@evaluateJavascript
                    if (focus != null) scope.launch {
                        withFrameNanos { }
                        bring.bringIntoView(Rect(0f, top * density, 1f, (top + 72f) * density))
                    }
                }
            }
        }
    )
    }
}
