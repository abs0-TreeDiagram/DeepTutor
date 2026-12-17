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
import java.io.ByteArrayInputStream

private const val ORIGIN = "https://reader.invalid/"
private val markup = Regex("""[\r\n$*_~\x60]|\\[\(\[]|^ {0,3}(?:#{1,6}\s|>|[-+]\s|\d+[.)]\s|-{3,})|\[.+?]\s*[(\[]""")
internal fun needsMarkup(text: String) = markup.containsMatchIn(text)
private val fontFile = Regex("""fonts/KaTeX_[A-Za-z0-9_-]+\.woff2""")
internal fun localMime(address: String): String? {
    if (!address.startsWith(ORIGIN)) return null
    return when (val path = address.removePrefix(ORIGIN)) {
        "katex.min.js", "marked.umd.js", "render.js" -> "application/javascript"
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

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun RichText(text: String, modifier: Modifier = Modifier) {
    if (!needsMarkup(text)) {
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
    AndroidView(
        modifier = modifier.fillMaxWidth().height(height.dp),
        factory = { ctx ->
            WebView(ctx).apply {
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
                        title?.removePrefix("dt-")?.toIntOrNull()?.let { height = (it+3).coerceIn(22,24000) }
                    }
                }
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) {
                        // Also measure the original text if a device cannot run the renderer.
                        view.evaluateJavascript("Math.ceil(document.getElementById('doc').getBoundingClientRect().height)") {
                            value -> value.toIntOrNull()?.let { height = (it + 3).coerceIn(22, 24000) }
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
        onRelease = { it.destroy() },
        update = { web ->
            if (web.tag != html) {
                web.tag = html
                web.loadDataWithBaseURL(ORIGIN,html,"text/html","utf-8",null)
            }
        }
    )
}
