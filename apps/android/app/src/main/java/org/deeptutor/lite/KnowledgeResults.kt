package org.deeptutor.lite

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipFile

/** Rebase MinerU's zero-based positions before joining independently parsed slices. */
internal object MinerUResults {
    private val skip = setOf("header", "footer", "page_header", "page_footer", "page_number")
    private val imageFields = setOf("img_path", "image_path")
    private val textFields = listOf(
        "text", "content", "table_body", "image_caption", "image_footnote",
        "table_caption", "table_footnote", "list_items", "code_body", "code_caption", "chart_caption"
    )

    private fun strings(v: Any?): List<String> = when (v) {
        is String -> listOf(v.trim()).filter { it.isNotBlank() }
        is JSONArray -> (0 until v.length()).flatMap { strings(v.opt(it)) }
        else -> emptyList()
    }

    private fun rebase(
        v: Any?, start: Int, count: Int, pathMap: Map<String, String>, images: MutableSet<String>,
        depth: Int = 0
    ) {
        require(depth < 50) { "教材数据嵌套过深。" }
        when (v) {
            is JSONObject -> for (field in v.keys().asSequence().toList()) {
                when {
                    field == "page_idx" || field == "page_index" -> {
                        val page = v.getInt(field)
                        require(page in 0 until count) { "MinerU 返回的页码超出原文范围。" }
                        v.put(field, start + page)
                    }
                    field in imageFields && !v.isNull(field) -> {
                        val value = v.optString(field, "").removePrefix("./")
                        if (value.isNotBlank()) {
                            val path = requireNotNull(pathMap[value]) { "MinerU 返回的图片引用不完整。" }
                            v.put(field, path)
                            images.add(path)
                        }
                    }
                    else -> rebase(v.opt(field), start, count, pathMap, images, depth + 1)
                }
            }
            is JSONArray -> for (i in 0 until v.length()) rebase(v.opt(i), start, count, pathMap, images, depth + 1)
        }
    }

    fun append(archive: File, dir: File, start: Int, count: Int) {
        ZipFile(archive).use { zip ->
            require(zip.size() <= 5000) { "MinerU 返回的文件过多。" }
            val entries = zip.entries().asSequence().filterNot { it.isDirectory }.toList()
            val content = requireNotNull(entries.singleOrNull { it.name.endsWith("_content_list.json") }) {
                "MinerU 缺少带页码的内容清单。"
            }
            val root = content.name.substringBeforeLast('/', "").let { if (it.isEmpty()) it else it + "/" }
            val md = entries.firstOrNull { it.name == root + "full.md" }
                ?: entries.firstOrNull { it.name.startsWith(root) && it.name.endsWith(".md") }
            val map = mutableMapOf<String, String>()
            var remaining = PAYLOAD_MAX
            for (entry in entries) {
                if (!entry.name.startsWith(root + "images/")) continue
                val rel = entry.name.removePrefix(root)
                require(imageName.matches(rel) && rel !in map) { "不支持的图片路径。" }
                val path = "images/p" + start + "_" + map.size + "." + rel.substringAfterLast('.')
                val dest = File(dir, path)
                dest.parentFile!!.mkdirs()
                zip.getInputStream(entry).use { src ->
                    dest.outputStream().use { sha256(src, it, minOf(32 * MIB, remaining)) }
                }
                remaining -= dest.length()
                map[rel] = path
            }
            fun body(entry: ZipEntry): String {
                require(entry.size in 1..(32 * MIB)) { "解析结果过大，请分册导入。" }
                val output = ByteArrayOutputStream()
                zip.getInputStream(entry).use { sha256(it, output, minOf(entry.size, remaining)) }
                remaining -= output.size()
                return output.toString("UTF-8")
            }
            val pages = Array(count) { StringBuilder() }
            val illustrations = Array(count) { linkedSetOf<String>() }
            val blocks = JSONArray(body(content))
            File(dir, "blocks.jsonl").bufferedAppend { writer ->
                for (block in blocks.objects()) {
                    val local = block.optInt("page_idx", block.optInt("page_index", -1))
                    require(local in pages.indices) { "无法还原教材页码。" }
                    rebase(block, start, count, map, illustrations[local])
                    writer.appendLine(block.toString())
                    if (block.optString("type") !in skip) {
                        val text = textFields.flatMap { strings(block.opt(it)) }.distinct().joinToString("\n")
                        if (text.isNotBlank()) pages[local].append(text).append("\n\n")
                    }
                }
            }
            File(dir, "pages.jsonl").bufferedAppend { writer ->
                for (i in pages.indices) {
                    writer.appendLine(
                        JSONObject().put("page", start + i + 1).put("text", pages[i].toString().trim())
                            .put("images", JSONArray(illustrations[i].toList())).toString()
                    )
                }
            }
            File(dir, "full.md").bufferedAppend { writer ->
                if (md != null) {
                    writer.appendLine(Regex("images/[A-Za-z0-9_.-]+").replace(body(md)) { map[it.value] ?: it.value })
                } else pages.forEach { writer.appendLine(it.toString()) }
            }
        }
    }

    private fun File.bufferedAppend(action: (java.io.BufferedWriter) -> Unit) {
        java.io.FileOutputStream(this, true).bufferedWriter().use(action)
    }
}
