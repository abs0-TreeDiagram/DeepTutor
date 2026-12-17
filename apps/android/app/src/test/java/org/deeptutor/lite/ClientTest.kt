package org.deeptutor.lite

import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ClientTest {
    @Test fun allMarkdownFormsReachTheLocalReader() {
        for (source in listOf("1. 第一步", "> 结论", "~~旧说法~~", "# 标题", "- 项目", "___", "正文\n下一行",
            "1) 说明", "甲 *强调* 乙", "文本__说明__", "[名称](https://example.org)", "\$x\$", "\\[x\\]")) {
            assertTrue(source, needsMarkup(source))
        }
        assertFalse(needsMarkup("一段普通话。"))
        for (path in listOf("katex.min.js", "marked.umd.js", "render.js", "katex.min.css", "fonts/KaTeX_Main-Regular.woff2")) {
            assertNotNull(localMime("https://reader.invalid/" + path))
        }
        for (url in listOf("file:///private", "https://other.invalid/render.js", "https://reader.invalid/../secret",
            "https://reader.invalid/reader.html", "https://reader.invalid/marked.umd.js?token=123")) {
            assertNull(localMime(url))
        }
    }

    @Test fun endpointIsSpecificAndPreservesPrefixes() {
        val url = "https://example.org/api/v1"
        assertEquals("$url/chat/completions",endpoint("$url/").toString())
        assertEquals("$url/embeddings",endpoint("$url/chat/completions","embeddings").toString())
        for (bad in listOf("http://example.org","https://user:pass@example.org/v1","https://example.org?key=test","file:///etc/hosts"))
            assertThrows(IllegalArgumentException::class.java) { endpoint(bad) }
    }

    @Test fun combinedContentAndNoCredentialLeak() {
        val req=asRequest("model",listOf(Message("user","看图",byteArrayOf(1,2,3))),true)
        val msg=req.getJSONArray("messages").getJSONObject(0).getJSONArray("content")
        assertEquals("看图",msg.getJSONObject(0).getString("text"))
        assertEquals("data:image/jpeg;base64,AQID",msg.getJSONObject(1).getJSONObject("image_url").getString("url"))
        assertTrue(req.getBoolean("stream"))
    }

    @Test fun chunksAndNonStreamFallback() {
        val parts = mutableListOf<String>()
        val raw = ": hello\ndata: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n" +
            "data: {\"choices\":[{\"delta\":{\"content\":\"答\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"案\"}}]}\n\ndata: [DONE]\n"
        val joined = parseAnswer(raw.toResponseBody()) { parts.add(it) }
        assertEquals(listOf("答","案"),parts)
        assertEquals("答案",joined)
        val normal = "{\n  \"choices\":[{\"message\":{\"content\":\"A\"}}]\n}"
        assertEquals("A",parseAnswer(normal.toResponseBody()) {})
        assertThrows(java.io.IOException::class.java) { parseAnswer(raw.substringBefore("data: [DONE]").toResponseBody()) {} }
    }

    @Test fun truncatedRepliesAreKeptButNeverMarkedComplete() {
        for (reason in listOf("length","content_filter")) {
            val partial = """{"choices":[{"finish_reason":"$reason","message":{"content":"半截回答"}}]}"""
            var output = ""
            assertThrows(java.io.IOException::class.java) { parseAnswer(partial.toResponseBody()) { output += it } }
            assertEquals("半截回答",output)
        }
    }

    @Test fun apiChecksFailuresAndUsesUserKeyOnlyForRequest() = runBlocking {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req=chain.request()
            assertEquals("Bearer test-token",req.header("Authorization"))
            assertEquals("https://example.org/v1/chat/completions",req.url.toString())
            val buffer=okio.Buffer()
            req.body!!.writeTo(buffer)
            assertFalse(buffer.readUtf8().contains("test-token"))
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("OK").code(200)
                .body("""{"choices":[{"message":{"content":"ok"}}]}""".toResponseBody("application/json".toMediaType())).build()
        }.build()
        val api=ModelApi(client)
        assertEquals("ok",api.send(ModelConfig("https://example.org/v1","mock","test-token"),
            listOf(Message("user","解释定义"))))
    }

    @Test fun readingAndMemoryBoundaries() {
        val text="第 2 页，第 9 页，PDF 第 2 页，第 99 页，第 0 页"
        assertEquals(listOf(2,9),referencedPages(text,12))
        assertEquals("用图解释",preferenceCommand("请记住，用图解释"))
        assertNull(preferenceCommand("本题先做讲解"))
        assertEquals("短一些",preferenceCommand("/记住 短一些"))
        assertEquals("&lt;/div&gt;&lt;script&gt;&amp;",escapeHtml("</div><script>&"))
        assertTrue(chatInstructions("偏好",listOf(Passage("书名",2,"片段"))).contains("《书名》PDF 第 2 页"))
    }

    @Test fun replayExcludesIncompleteOrUnpairedAnswers() {
        val rows=listOf(Turn(1,"user","abc"),Turn(2,"assistant","def"),Turn(3,"user","ghi"),
            Turn(4,"assistant","jkl",state="interrupted"),Turn(5,"user","xyz"),Turn(6,"assistant","",state="streaming"))
        assertEquals(listOf(3L,5L),contextWindow(rows,9).map { it.id })
        assertEquals("xyz",contextWindow(rows,1).single().text)
    }

    @Test fun searchBlendsKeywordsAndSemanticScores() {
        assertEquals(listOf(3,1,5),combineRanks(listOf(1,3,2),listOf(5,3,6),3))
        assertArrayEquals(floatArrayOf(0.6f,0.8f), normalized(floatArrayOf(3f,4f)),0.001f)
        assertThrows(IllegalArgumentException::class.java){normalized(floatArrayOf(0f))}
    }
}
