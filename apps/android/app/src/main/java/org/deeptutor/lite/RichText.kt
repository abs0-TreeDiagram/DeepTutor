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
private val markup = Regex("""(\\[\(\[]|\$[^\s]|\*\*|^#{1,4} |^\s*[-*] |\x60)""", RegexOption.MULTILINE)
private val pageLink = Regex("""(?:PDF\s*)?第\s*(\d{1,5})\s*页""",RegexOption.IGNORE_CASE)

internal fun referencedPages(text: String, maxPage: Int): List<Int> = pageLink.findAll(text)
    .mapNotNull { it.groupValues[1].toIntOrNull() }.filter { it in 1..maxPage }.distinct().take(10).toList()

internal fun escapeHtml(text: String): String = text.replace("&","&amp;")
    .replace("<","&lt;").replace(">","&gt;").replace("\"","&quot;")

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun RichText(text: String, modifier: Modifier = Modifier) {
    if (!markup.containsMatchIn(text)) {
        SelectionContainer { Text(text, modifier, style = MaterialTheme.typography.bodyLarge) }
        return
    }
    val dark = isSystemInDarkTheme()
    val fontSize = (16 * LocalDensity.current.fontScale).coerceIn(13f,32f)
    // The WebChromeClient lives as long as its WebView, across content changes.
    var height by remember { mutableIntStateOf(45) }
    val html = remember(text,dark,fontSize) {
        val color = if (dark) "#e0ebe6" else "#172621"
        """<!doctype html><html><head>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'self' 'unsafe-inline';font-src 'self';script-src 'self'">
        <link rel="stylesheet" href="katex.min.css">
        <style>html,body{margin:0;padding:0;color:$color;background:transparent;font-size:${fontSize}px;font-family:sans-serif}
        #doc{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.68;padding:1px 0}
        .katex{font-size:1.04em;white-space:normal}.katex-display{margin:.6em 0;overflow-x:auto;overflow-y:hidden}
        pre,code{background:#899a9520;border-radius:6px;white-space:pre-wrap;font-size:.92em}
        pre{padding:10px}h2,h3{margin:6px 0;font-size:1.13em}h2{font-size:1.27em}</style>
        <script defer src="katex.min.js"></script><script defer src="contrib/auto-render.min.js"></script>
        <script defer src="render.js"></script></head><body><div id="doc">${escapeHtml(text)}</div></body></html>"""
    }
    AndroidView(
        modifier = modifier.fillMaxWidth().height(height.dp),
        factory = { ctx ->
            WebView(ctx).apply {
                setBackgroundColor(0)
                settings.apply {
                    javaScriptEnabled = true
                    allowFileAccess = false; allowContentAccess = false
                    blockNetworkLoads = true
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
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                    override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse {
                        val address = req.url.toString()
                        val file = address.removePrefix(ORIGIN)
                        val mime = when (file) {
                            "katex.min.js","contrib/auto-render.min.js","render.js" -> "application/javascript"
                            "katex.min.css" -> "text/css"
                            else -> if (file.matches(Regex("""fonts/KaTeX_[A-Za-z0-9_-]+\.woff2"""))) "font/woff2" else null
                        }
                        if (address.startsWith(ORIGIN) && mime != null) {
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
