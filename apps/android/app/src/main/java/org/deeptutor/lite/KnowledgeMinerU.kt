package org.deeptutor.lite

import android.content.Context
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.TimeUnit

private const val PART_PAGES = 180
private const val UPLOAD_LIMIT = 198_000_000L

/** All uploads are explicit. Only requests to the MinerU API carry credentials. */
internal class MinerUApi(
    private val token: String,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .writeTimeout(300, TimeUnit.SECONDS)
        .callTimeout(360, TimeUnit.SECONDS)
        .followSslRedirects(false)
        .build(),
    private val pause: () -> Unit = { Thread.sleep(4000) }
) {
    private fun request(path: String, payload: JSONObject? = null): JSONObject {
        val builder = Request.Builder().url("https://mineru.net/api/v4/" + path)
            .header("Authorization", "Bearer " + token)
        if (payload != null) builder.post(payload.toString().toRequestBody("application/json".toMediaType()))
        return client.newCall(builder.build()).execute().use { response ->
            check(response.isSuccessful) {
                when (response.code) {
                    401, 403 -> "MinerU 拒绝了密钥，请检查密钥是否有效。"
                    429 -> "MinerU 请求过于频繁，请稍后重试。"
                    else -> "MinerU 请求失败（HTTP " + response.code + "）。"
                }
            }
            val result = JSONObject(response.peekBody(MIB).string())
            check(result.optInt("code", 0) == 0) { "MinerU 未接受请求（" + result.optInt("code") + "）。" }
            result.getJSONObject("data")
        }
    }

    private fun endpoint(url: String): Request.Builder {
        require(url.startsWith("https://")) { "MinerU 返回了无效的传输地址。" }
        return Request.Builder().url(url)
    }

    private fun submit(pdf: File, model: String): String {
        val file = JSONObject().put("name", "document.pdf").put("is_ocr", false)
        val data = request(
            "file-urls/batch",
            JSONObject().put("files", JSONArray().put(file)).put("model_version", model)
                .put("enable_formula", true).put("enable_table", true)
        )
        val batch = data.getString("batch_id")
        require(batch.matches(Regex("[A-Za-z0-9_-]{1,160}"))) { "MinerU 任务编号无效。" }
        val upload = endpoint(data.getJSONArray("file_urls").getString(0)).put(pdf.asRequestBody()).build()
        client.newCall(upload).execute().use { response ->
            check(response.isSuccessful) { "上传失败（HTTP " + response.code + "）。" }
        }
        return batch
    }

    fun download(pdf: File, model: String, ticket: File, archive: File, progress: (String) -> Unit) {
        if (ticket.isFile && System.currentTimeMillis() - ticket.lastModified() > 24 * 3600_000L) ticket.delete()
        val batch = if (ticket.exists()) ticket.readText() else {
            progress("正在上传")
            submit(pdf, model).also { ticket.writeText(it) }
        }
        require(batch.matches(Regex("[A-Za-z0-9_-]{1,160}"))) { "MinerU 任务编号无效。" }
        val start = System.nanoTime()
        while (System.nanoTime() - start < TimeUnit.MINUTES.toNanos(12)) {
            val data = try {
                request("extract-results/batch/" + batch)
            } catch (e: IllegalStateException) {
                // A rejected or expired task cannot be resumed with another key.
                ticket.delete()
                throw e
            }
            val task = data.optJSONArray("extract_result")?.optJSONObject(0)
            when (task?.optString("state")) {
                "failed" -> {
                    ticket.delete()
                    error("MinerU 解析失败，请检查原文件和解析额度。")
                }
                "done" -> {
                    progress("正在下载结果")
                    val temp = File(archive.parentFile, archive.name + ".part")
                    try {
                        val fetch = endpoint(task.getString("full_zip_url")).build()
                        client.newCall(fetch).execute().use { response ->
                            if (response.code in setOf(403, 404)) ticket.delete()
                            check(response.isSuccessful) { "解析结果下载失败，请重试。" }
                            temp.outputStream().use { sha256(requireNotNull(response.body).byteStream(), it) }
                        }
                        check(temp.renameTo(archive)) { "保存解析结果失败。" }
                        ticket.delete()
                        return
                    } finally {
                        temp.delete()
                    }
                }
                else -> {
                    val status = task?.optJSONObject("extract_progress")
                    progress(if (status != null && status.optInt("total_pages") > 0)
                        "已解析 " + status.optInt("extracted_pages") + "/" + status.optInt("total_pages") + " 页"
                    else "等待 MinerU 解析")
                }
            }
            pause()
        }
        error("MinerU 尚未完成解析。重新选择同一文件可继续检查进度。")
    }
}

internal class KnowledgeMinerU(
    private val app: Context,
    private val library: KnowledgeLibrary,
    private val apiFactory: (String) -> MinerUApi = { MinerUApi(it) }
) {
    private companion object {
        val monitor = Any()
    }

    fun parse(
        input: InputStream, name: String, token: String, model: String, progress: (String) -> Unit
    ): Book = synchronized(monitor) {
        val scratch = File(app.cacheDir, "mineru")
        scratch.mkdirs()
        val work = File(scratch, "work-" + UUID.randomUUID())
        check(work.mkdir()) { "无法创建教材临时目录。" }
        try {
            progress("正在检查 PDF")
            val file = File(work, "input.pdf")
            val id = input.use { src -> file.outputStream().use { sha256(src, it) } }
            library.book(id)?.let { return@synchronized it }
            val key = token.trim()
            require(key.isNotEmpty()) { "请在设置中填写 MinerU 密钥。" }
            val mode = model.trim().lowercase().ifBlank { "pipeline" }
            require(mode in setOf("pipeline", "vlm")) { "请选用 pipeline 或 vlm 解析模型。" }
            val pages = library.countPages(file)
            require(pages in 1..10_000) { "请使用不超过一万页的 PDF。" }
            val dir = File(work, id)
            check(dir.mkdir())
            val source = File(dir, "source.pdf")
            check(file.renameTo(source))
            val history = File(scratch, id + "-" + mode)
            history.mkdirs()
            val api = apiFactory(key)
            fun process(part: File, start: Int, end: Int) {
                val stem = start.toString() + "-" + end
                val zip = File(history, stem + ".zip")
                val ticket = File(history, stem + ".batch")
                val label = "第 " + (start + 1) + " 至 " + end + " 页，"
                if (!zip.isFile) {
                    api.download(part, mode, ticket, zip) { progress(label + it) }
                } else progress(label + "复用已完成的解析")
                try {
                    MinerUResults.append(zip, dir, start, end - start)
                } catch (e: Exception) {
                    zip.delete()
                    throw e
                }
            }
            if (pages <= PART_PAGES && source.length() <= UPLOAD_LIMIT) {
                process(source, 0, pages)
            } else {
                PDFBoxResourceLoader.init(app)
                val memory = MemoryUsageSetting.setupMixed(32 * MIB).setTempDir(work)
                PDDocument.load(source, memory).use { document ->
                    var start = 0
                    val piece = File(work, "part.pdf")
                    while (start < pages) {
                        var count = minOf(PART_PAGES, pages - start)
                        progress("正在拆分教材，起始页 " + (start + 1))
                        while (true) {
                            PDDocument(memory).use { out ->
                                for (i in start until start + count) {
                                    val page = document.getPage(i)
                                    val copied = out.importPage(page)
                                    copied.resources = page.resources
                                    // Do not follow a link to another page into a split document.
                                    copied.annotations = emptyList()
                                }
                                out.save(piece)
                            }
                            if (piece.length() <= UPLOAD_LIMIT) break
                            require(count > 1) { "原文中有单页超出上传限制，请先压缩 PDF。" }
                            count /= 2
                        }
                        process(piece, start, start + count)
                        piece.delete()
                        start += count
                    }
                }
            }
            File(dir, "mineru.json").writeText(JSONObject().put("model", mode).toString())
            val title = name.substringAfterLast('/').substringAfterLast('\\').substringBeforeLast('.')
                .filterNot { it.isISOControl() }.trim().take(200).ifBlank { "未命名教材" }
            progress("正在建立教材索引")
            library.addParsed(dir, title, pages).also { history.deleteRecursively() }
        } finally {
            work.deleteRecursively()
        }
    }
}
