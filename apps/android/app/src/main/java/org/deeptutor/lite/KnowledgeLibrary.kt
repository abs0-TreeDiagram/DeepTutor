package org.deeptutor.lite

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

internal const val MIB = 1_048_576L
private const val PACK_LIMIT = 2_048 * MIB
private const val ENTRY_LIMIT = 20_000
private val sha = Regex("[0-9a-f]{64}")
internal val imageName = Regex("images/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\\.(?i:png|jpe?g|webp|gif|bmp)")
private val normalFiles = setOf("source.pdf", "pages.jsonl", "full.md", "blocks.jsonl", "mineru.json")
private val safePath = Regex("[0-9a-f]{64}/.+")
private const val MANIFEST = "manifest.json"

internal fun sha256(input: InputStream, output: OutputStream? = null, limit: Long = PAYLOAD_MAX): String {
    val hash = MessageDigest.getInstance("SHA-256")
    val buf = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
        val n = input.read(buf)
        if (n < 0) break
        total += n
        require(total <= limit) { "教材文件过大，请拆分为较小的文件。" }
        hash.update(buf, 0, n)
        output?.write(buf, 0, n)
    }
    return hash.digest().joinToString("") { "%02x".format(it) }
}

internal const val PAYLOAD_MAX = 512 * MIB

internal fun JSONArray.objects() = (0 until length()).asSequence().map { getJSONObject(it) }

private fun fileLimit(name: String): Long = when (name) {
    MANIFEST -> 5 * MIB
    "mineru.json" -> 4096L
    "pages.jsonl", "blocks.jsonl", "full.md" -> 96 * MIB
    "source.pdf" -> PAYLOAD_MAX
    else -> 32 * MIB
}

private fun mediaFile(path: String): Boolean = path in normalFiles || imageName.matches(path)

private fun unpack(input: InputStream, stage: File): Map<String, String> {
    val hashes = mutableMapOf<String, String>()
    var remaining = PACK_LIMIT
    ZipInputStream(input.buffered()).use { zip ->
        while (true) {
            val entry = zip.nextEntry ?: break
            val name = entry.name
            val rel = name.substringAfter("/")
            require(name == MANIFEST || (safePath.matches(name) && mediaFile(rel))) { "教材包含未知路径。" }
            require(!entry.isDirectory && name !in hashes && hashes.size < ENTRY_LIMIT) { "教材条目重复或过多。" }
            val file = File(stage, name)
            file.parentFile!!.mkdirs()
            require(file.createNewFile()) { "教材文件名冲突。" }
            hashes[name] = file.outputStream().use { sha256(zip, it, minOf(remaining, fileLimit(rel))) }
            remaining -= file.length()
        }
    }
    require(hashes.remove(MANIFEST) != null) { "该文件缺少教材清单。" }
    return hashes
}

/** Each PDF and its page map remain together. Indexes are rebuilt locally. */
internal class KnowledgeLibrary(private val root: File, val countPages: (File) -> Int) {
    private companion object {
        val publishing = Any()
    }

    private fun directory(id: String): File {
        require(sha.matches(id)) { "教材编号无效。" }
        return File(root, id)
    }

    private fun metadata(dir: File) = JSONObject(File(dir, MANIFEST).readText())

    fun book(id: String): Book? {
        val dir = directory(id)
        if (!dir.isDirectory) return null
        val meta = metadata(dir)
        return Book(id, meta.getString("title"), meta.getInt("pages"))
    }

    fun books(): List<Book> = synchronized(publishing) {
        root.listFiles().orEmpty().filter { it.isDirectory && sha.matches(it.name) }
            .mapNotNull { book(it.name) }.sortedBy { it.title }
    }

    fun pdf(id: String): File = File(directory(id), "source.pdf")
    fun remove(id: String) {
        synchronized(publishing) {
            val dir = directory(id)
            if (!dir.exists()) return
            val pending = File(root, ".removed-" + UUID.randomUUID())
            check(dir.renameTo(pending)) { "教材正被使用，请稍后重试。" }
            check(pending.deleteRecursively()) { "移除教材时有文件未能清理。" }
        }
    }

    fun importPack(input: InputStream): Int {
        val stage = File(root, ".import-" + UUID.randomUUID())
        check(stage.mkdirs()) { "无法准备导入目录。" }
        try {
            val hashes = unpack(input, stage).toMutableMap()
            val manifest = JSONObject(File(stage, MANIFEST).readText())
            require(manifest.getString("format") == "dtkb" && manifest.getInt("version") == 1) { "不支持此教材包版本。" }
            val records = manifest.getJSONArray("books")
            require(records.length() in 1..100) { "一个包可以包含 1 至 100 本教材。" }
            val dirs = records.objects().map { row ->
                val id = row.getString("id")
                require(sha.matches(id)) { "教材编号无效。" }
                val paths = row.getJSONObject("files")
                val dir = File(stage, id)
                for (path in paths.keys()) {
                    require(mediaFile(path) && hashes.remove(id + "/" + path) == paths.getString(path)) {
                        "教材中有文件缺失或校验失败。"
                    }
                }
                prepare(dir, row)
                dir
            }.toList()
            require(hashes.isEmpty()) { "教材包中有未登记的文件。" }
            return publish(dirs)
        } finally {
            stage.deleteRecursively()
        }
    }

    /** Commit the output of a completed MinerU job through the same page validation. */
    fun addParsed(dir: File, title: String, pages: Int): Book {
        val paths = JSONObject()
        var total = 0L
        dir.walkTopDown().filter { it.isFile }.forEach { file ->
            val name = file.relativeTo(dir).invariantSeparatorsPath
            total += file.length()
            require(mediaFile(name) && paths.length() < ENTRY_LIMIT - 1 && total <= PACK_LIMIT) { "解析文件名或大小不受支持。" }
            paths.put(name, file.inputStream().use { sha256(it, limit = fileLimit(name)) })
        }
        val id = paths.getString("source.pdf")
        require(dir.name == id) { "原文已更改，请重新选择文件。" }
        val meta = JSONObject().put("id", id).put("title", title).put("pages", pages).put("files", paths)
        prepare(dir, meta)
        publish(listOf(dir))
        return checkNotNull(book(id))
    }

    private fun prepare(dir: File, row: JSONObject) {
        val id = row.getString("id")
        val title = row.getString("title")
        val pages = row.getInt("pages")
        require(title.isNotBlank() && title.length <= 255 && !title.any { it.isISOControl() }) { "教材标题无效。" }
        val paths = row.getJSONObject("files")
        require(paths.getString("source.pdf") == id && paths.has("pages.jsonl")) { "原文和解析结果不匹配。" }
        require(pages in 1..10_000 && countPages(File(dir, "source.pdf")) == pages) { "PDF 页数与清单不一致。" }
        KnowledgeIndex.build(dir, pages)
        // Only persist known fields, never copy local paths or settings from the sender.
        File(dir, MANIFEST).writeText(
            JSONObject().put("id", id).put("title", title).put("pages", pages).put("files", paths).toString()
        )
    }

    private fun publish(dirs: List<File>): Int = synchronized(publishing) {
        // A first direct PDF is staged in cacheDir. No library has been created yet.
        check(root.isDirectory || root.mkdirs()) { "无法创建本机书架。" }
        val moved = mutableListOf<File>()
        try {
            dirs.forEach {
                val target = directory(it.name)
                if (!target.exists()) {
                    check(it.renameTo(target)) { "无法保存教材，请检查可用空间。" }
                    moved.add(target)
                }
            }
            moved.size
        } catch (failure: Exception) {
            moved.forEach { it.deleteRecursively() }
            throw failure
        }
    }

    fun exportPack(id: String, output: OutputStream) {
        val dir = directory(id)
        val meta = metadata(dir)
        val manifest = JSONObject().put("format", "dtkb").put("version", 1)
            .put("books", JSONArray().put(meta))
        ZipOutputStream(output.buffered()).use { zip ->
            zip.putNextEntry(ZipEntry(MANIFEST))
            zip.write(manifest.toString().toByteArray())
            zip.closeEntry()
            val files = meta.getJSONObject("files")
            for (path in files.keys()) {
                require(mediaFile(path))
                zip.putNextEntry(ZipEntry(id + "/" + path))
                val actual = File(dir, path).inputStream().use { sha256(it, zip, fileLimit(path)) }
                check(files.getString(path) == actual) { "教材文件已更改，请重新导入。" }
                zip.closeEntry()
            }
        }
    }

    fun search(id: String, query: String, limit: Int): List<Passage> {
        val selected = book(id) ?: return emptyList()
        return KnowledgeIndex.search(directory(id), selected, query, limit)
    }

    private fun page(id: String, page: Int): JSONObject {
        val selected = requireNotNull(book(id)) { "未找到教材。" }
        require(page in 1..selected.pages) { "页码超出范围。" }
        return KnowledgeIndex.read(directory(id), page)
    }

    fun imageFiles(id: String, page: Int): List<File> {
        val names = page(id, page).optJSONArray("images") ?: return emptyList()
        return (0 until names.length()).map { File(directory(id), names.getString(it)) }
    }

    fun pageText(id: String, page: Int): String = page(id, page).getString("text")
}
