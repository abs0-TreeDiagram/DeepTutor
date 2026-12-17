package org.deeptutor.lite

import android.content.Context
import android.graphics.Color
import androidx.test.core.app.ApplicationProvider
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.rendering.PDFRenderer
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Native Android PDFium is not part of the Windows test runtime. We use the
 * bundled PDFBox Android reader to count and rasterize actual PDF bytes here. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "zh-rCN-sw800dp-w1200dp-h800dp-land-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class KnowledgeTabletTest {
    private fun document(): ByteArray {
        val bytes = ByteArrayOutputStream()
        PDDocument().use { pdf ->
            for (number in 1..181) {
                val page = PDPage(PDRectangle(200f + number, 424f))
                pdf.addPage(page)
                PDPageContentStream(pdf, page).use { canvas ->
                    canvas.addRect(if (number == 181) 100f else 10f, 10f, 40f, 25f)
                    canvas.fill()
                }
            }
            pdf.save(bytes)
        }
        return bytes.toByteArray()
    }

    private fun result(fragment: Int): ByteArray {
        val text = if (fragment == 1) "积分上限" else "高斯曲率"
        val row = JSONObject().put("text", text).put("type", "text")
            .put("page_idx", if (fragment == 1) 179 else 0)
        val output = ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            zip.putNextEntry(ZipEntry("full.md"))
            zip.write(text.toByteArray())
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("full_content_list.json"))
            zip.write(JSONArray().put(row).toString().toByteArray())
            zip.closeEntry()
        }
        return output.toByteArray()
    }

    @Test fun splitResumeRecoverAndRenderLastPhysicalPage() {
        val app = ApplicationProvider.getApplicationContext<Context>()
        PDFBoxResourceLoader.init(app)
        val input = document()
        val count: (File) -> Int = { source -> PDDocument.load(source).use { it.numberOfPages } }
        val library = KnowledgeLibrary(File(app.filesDir, "new-bookshelf"), count)
        var submissions = 0
        val uploads = mutableListOf<Int>()
        var disconnect = true
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            // This application interceptor returns or throws on every path.
            // There is no call to proceed(), DNS or external API.
            val request = chain.request()
            val path = request.url.encodedPath
            val number = path.substringAfterLast('/').toIntOrNull() ?: 0
            val body = when {
                path == "/api/v4/file-urls/batch" -> {
                    submissions++
                    val data = JSONObject().put("batch_id", submissions.toString())
                        .put("file_urls", JSONArray().put("https://sample.invalid/upload/" + submissions))
                    JSONObject().put("code", 0).put("data", data).toString().toResponseBody()
                }
                path.startsWith("/upload/") -> {
                    val sent = Buffer().also { checkNotNull(request.body).writeTo(it) }.readByteArray()
                    PDDocument.load(sent).use { pdf ->
                        uploads.add(pdf.numberOfPages)
                        val first = if (number == 1) 201f else 381f
                        assertEquals(first, pdf.getPage(0).mediaBox.width, 0.01f)
                        assertEquals(first + pdf.numberOfPages - 1, pdf.getPage(pdf.numberOfPages - 1).mediaBox.width, 0.01f)
                    }
                    "".toResponseBody()
                }
                path.startsWith("/api/v4/extract-results/batch/") -> {
                    if (number == 2 && disconnect) throw IOException("offline fixture")
                    val item = JSONObject().put("state", "done").put("full_zip_url", "https://sample.invalid/zip/" + number)
                    val data = JSONObject().put("extract_result", JSONArray().put(item))
                    JSONObject().put("code", 0).put("data", data).toString().toResponseBody()
                }
                path.startsWith("/zip/") -> result(number).toResponseBody()
                else -> error("Unexpected offline call")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(body).build()
        }.build()
        val parser = KnowledgeMinerU(app, library) { MinerUApi(it, client) {} }
        val notices = mutableListOf<String>()
        fun parse() = parser.parse(input.inputStream(), "示例.pdf", "fixture", "vlm") { notices.add(it) }
        val interrupted = runCatching { parse() }.exceptionOrNull()
        assertEquals("offline fixture", interrupted?.message)
        assertTrue(library.books().isEmpty())
        disconnect = false
        val book = parse()
        assertEquals(181, book.pages)
        assertEquals(book, parse())
        assertEquals(2, submissions)
        assertEquals(listOf(180, 1), uploads)
        assertTrue(notices.any { it.contains("复用已完成的解析") })
        assertEquals(180, library.search(book.id, "积分上限", 1).single().page)
        assertEquals(181, library.search(book.id, "高斯曲率", 1).single().page)
        assertArrayEquals(input, library.pdf(book.id).readBytes())
        val pack = ByteArrayOutputStream()
        library.exportPack(book.id, pack)
        val dest = KnowledgeLibrary(File(app.filesDir, "imported"), count)
        assertEquals(1, dest.importPack(pack.toByteArray().inputStream()))
        assertEquals("高斯曲率", dest.pageText(book.id, 181))
        PDDocument.load(dest.pdf(book.id)).use { pdf ->
            val image = PDFRenderer(pdf).renderImage(180)
            assertEquals(381, image.width)
            assertEquals(424, image.height)
            assertTrue(Color.red(image.getPixel(110, image.height - 20)) < 100)
            assertTrue(Color.red(image.getPixel(20, image.height - 20)) > 155)
            image.recycle()
        }
    }
}
