package org.deeptutor.lite

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class KnowledgeTransferTest {
    @get:Rule val temp = TemporaryFolder()

    private fun bookDir(raw: String = "mock-pdf"): File {
        val id = sha256(raw.byteInputStream())
        val dir = temp.newFolder(id)
        File(dir, "source.pdf").writeText(raw)
        return dir
    }

    private fun fakeSlice(text: String, index: Int = 0, image: String = "figure.png"): File {
        val file = temp.newFile()
        val caption = JSONArray().put("图示")
        val block = JSONObject().put("type", "image").put("page_idx", index)
            .put("image_caption", caption).put("img_path", "images/" + image)
            .put("children", JSONArray().put(JSONObject().put("page_idx", index)))
        val data = JSONArray().put(block)
            .put(JSONObject().put("type", "header").put("text", "不可见页眉").put("page_idx", index))
            .put(JSONObject().put("type", "text").put("text", text).put("page_idx", index))
        ZipOutputStream(file.outputStream()).use { out ->
            out.putNextEntry(ZipEntry("auto/full.md"))
            out.write((text + "\n![](images/" + image + ")").toByteArray())
            out.closeEntry()
            out.putNextEntry(ZipEntry("auto/full_content_list.json"))
            out.write(data.toString().toByteArray())
            out.closeEntry()
            out.putNextEntry(ZipEntry("auto/images/" + image))
            out.write(("image-" + text).toByteArray())
            out.closeEntry()
        }
        return file
    }

    @Test fun longBookRetainsOriginalPagesImagesAndFormulas() {
        val dir = bookDir()
        MinerUResults.append(fakeSlice("第一章 线性映射", 1), dir, 0, 180)
        MinerUResults.append(fakeSlice("Gauss曲率公式 curvature \\kappa"), dir, 180, 1)
        val blocks = File(dir, "blocks.jsonl").readLines().map { JSONObject(it) }
        assertEquals(180, blocks[3].getJSONArray("children").getJSONObject(0).getInt("page_idx"))
        // Direct parsing must work on a clean install before any .dtkb import.
        val kb = KnowledgeLibrary(File(temp.root, "new-shelf")) { 181 }
        val book = kb.addParsed(dir, "几何", 181)
        assertEquals(181, book.pages)
        assertEquals(181, kb.search(book.id, "曲率公式", 4).first().page)
        assertEquals(181, kb.search(book.id, "GAUSS", 1).single().page)
        assertEquals(181, kb.search(book.id, "\\kappa", 1).single().page)
        assertEquals(2, kb.search(book.id, "线性映射", 2).first().page)
        assertTrue(kb.search(book.id, "页眉", 2).isEmpty())
        assertTrue(kb.pageText(book.id, 1).isEmpty())
        assertTrue(kb.pageText(book.id, 181).contains("曲率"))
        val a = kb.imageFiles(book.id, 2).single()
        val b = kb.imageFiles(book.id, 181).single()
        assertTrue(a.name != b.name)
        assertTrue(a.readText().contains("第一章") && b.readText().contains("Gauss"))
        assertFalse(kb.search(book.id, "", 1).isEmpty())
        val bytes = ByteArrayOutputStream()
        kb.exportPack(book.id, bytes)
        val kb2 = KnowledgeLibrary(temp.newFolder()) { 181 }
        assertEquals(1, kb2.importPack(bytes.toByteArray().inputStream()))
        assertEquals(0, kb2.importPack(bytes.toByteArray().inputStream()))
        assertEquals(book, kb2.books().single())
        assertEquals(kb.pageText(book.id, 181), kb2.pageText(book.id, 181))
        assertArrayEquals(kb.pdf(book.id).readBytes(), kb2.pdf(book.id).readBytes())
        assertArrayEquals(b.readBytes(), kb2.imageFiles(book.id, 181).single().readBytes())
        kb2.remove(book.id)
        assertTrue(kb2.books().isEmpty())
        assertTrue(kb.pdf(book.id).exists())
    }

    @Test fun rejectsMalformedPageAndAssetData() {
        val dir = bookDir()
        assertTrue(runCatching { MinerUResults.append(fakeSlice("a", 2), dir, 0, 2) }.isFailure)
        assertTrue(runCatching { MinerUResults.append(fakeSlice("a", 0, "../x.png"), dir, 0, 2) }.isFailure)
        assertFalse(File(dir, "x.png").exists())
    }

    @Test fun neverPublishesAnIncompletePack() {
        val root = temp.newFolder()
        val kb = KnowledgeLibrary(root) { 1 }
        for (error in listOf("digest", "page", "asset", "entry", "traversal", "missing")) {
            val buf = ByteArrayOutputStream()
            ZipOutputStream(buf).use { out ->
                val books = JSONArray()
                for (n in 1..2) {
                    val src = "mock-pdf-" + n
                    val id = sha256(src.byteInputStream())
                    val files = JSONObject()
                    fun add(name: String, data: String) {
                        files.put(name, sha256(data.byteInputStream()))
                        out.putNextEntry(ZipEntry(id + "/" + name))
                        out.write(data.toByteArray())
                        out.closeEntry()
                    }
                    val page = JSONObject().put("page", 1).put("text", "A")
                    add("source.pdf", src)
                    if (n == 2) when (error) {
                        "page" -> page.put("page", 2)
                        "asset" -> page.put("images", JSONArray().put("images/gone.png"))
                        "entry" -> add("other.dat", "...")
                        "traversal" -> add("../../bad.txt", "...")
                        "digest" -> files.put("source.pdf", "a".repeat(64))
                        "missing" -> files.put("images/missing.png", "b".repeat(64))
                    }
                    add("pages.jsonl", page.toString() + "\n")
                    books.put(JSONObject().put("id", id).put("title", "Book").put("pages", 1).put("files", files))
                }
                out.putNextEntry(ZipEntry("manifest.json"))
                out.write(JSONObject().put("format", "dtkb").put("version", 1).put("books", books).toString().toByteArray())
                out.closeEntry()
            }
            assertTrue(error, runCatching { kb.importPack(buf.toByteArray().inputStream()) }.isFailure)
            assertTrue(root.listFiles().orEmpty().isEmpty())
            assertFalse(File(root, "bad.txt").exists())
        }
    }

    @Test fun usesTokenOnlyAtMinerUAndResumesFromBatchTicket() {
        val pdf = temp.newFile().apply { writeText("local-pdf") }
        val ticket = File(temp.root, "job.batch")
        val archive = File(temp.root, "part.zip")
        val calls = mutableListOf<String>()
        var fail = true
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            calls.add(request.method)
            if (request.url.host == "mineru.net") {
                assertEquals("Bearer sample-token", request.header("Authorization"))
            } else {
                assertEquals("files.invalid", request.url.host)
                assertNull(request.header("Authorization"))
                assertNull(request.body?.contentType())
            }
            val result = when (request.url.encodedPath) {
                "/api/v4/file-urls/batch" -> """{"code":0,"data":{"batch_id":"id","file_urls":["https://files.invalid/input"]}}"""
                "/input" -> "ok"
                "/api/v4/extract-results/batch/id" -> {
                    if (fail) throw java.io.IOException("test offline")
                    """{"code":0,"data":{"extract_result":[{"state":"done","full_zip_url":"https://files.invalid/output"}]}}"""
                }
                "/output" -> "test archive"
                else -> error("Unexpected request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK").body(result.toResponseBody()).build()
        }.build()
        val api = MinerUApi("sample-token", client) {}
        assertTrue(runCatching { api.download(pdf, "vlm", ticket, archive) {} }.isFailure)
        assertTrue(ticket.exists())
        fail = false
        api.download(pdf, "vlm", ticket, archive) {}
        assertFalse(ticket.exists())
        assertEquals(listOf("POST", "PUT", "GET", "GET", "GET"), calls)
        assertEquals("test archive", archive.readText())
    }
}
