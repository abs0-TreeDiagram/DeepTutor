package org.deeptutor.lite

import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.Base64
import java.util.concurrent.TimeUnit

data class ModelConfig(
    val url: String = "https://api.openai.com/v1",
    val model: String = "",
    val key: String = "",
    val minerToken: String = "",
    val minerModel: String = "pipeline",
    val embedding: String = ""
)

data class Message(val role: String, val text: String, val image: ByteArray? = null)

internal fun endpoint(raw: String, path: String = "chat/completions"): HttpUrl {
    val base = raw.trim().removeSuffix("/").removeSuffix("/chat/completions").toHttpUrlOrNull()
    require(base != null && base.isHttps && base.username.isEmpty() && base.password.isEmpty() &&
        base.query == null && base.fragment == null) { "请填写 HTTPS 接口地址，例如 https://api.openai.com/v1" }
    return base.newBuilder().addPathSegments(path).build()
}

internal fun asRequest(model: String, messages: List<Message>, stream: Boolean): JSONObject {
    require(model.isNotBlank()) { "请先在设置中填写模型名称。" }
    val history = JSONArray()
    messages.forEach { message ->
        val image = message.image
        val payload = if (image == null) message.text else {
            val mime = if (image.firstOrNull()?.toInt() == -119) "image/png" else "image/jpeg"
            val url = "data:$mime;base64," + Base64.getEncoder().encodeToString(image)
            JSONArray().put(JSONObject().put("type", "text").put("text", message.text))
                .put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", url)))
        }
        history.put(JSONObject().put("role", message.role).put("content", payload))
    }
    return JSONObject().put("model", model.trim()).put("messages", history).put("stream", stream)
}

private fun JSONObject.answerPiece(): String {
    if (has("error")) throw IOException("模型服务返回错误，请检查模型名、权限和输入长度。")
    val choice = optJSONArray("choices")?.optJSONObject(0) ?: return ""
    val part = choice.optJSONObject("delta") ?: choice.optJSONObject("message") ?: return ""
    return when (val content = part.opt("content")) {
        is String -> content
        is JSONArray -> (0 until content.length()).joinToString("") { content.optJSONObject(it)?.optString("text").orEmpty() }
        else -> ""
    }
}

internal fun parseAnswer(response: ResponseBody, onText: (String) -> Unit): String {
    val src = response.source()
    val answer = StringBuilder()
    var ended = false
    fun accept(payload: String) {
        val obj = JSONObject(payload)
        val content = obj.answerPiece()
        if (content.isNotEmpty()) {
            answer.append(content)
            onText(content)
        }
        val choice = obj.optJSONArray("choices")?.optJSONObject(0)
        if (choice != null && !choice.isNull("finish_reason")) {
            when (choice.optString("finish_reason")) {
                "length" -> throw IOException("回复达到了模型长度上限。请分段提问。")
                "content_filter" -> throw IOException("服务未返回完整内容，请调整问题。")
                "stop", "end_turn", "eos" -> ended = true
            }
        }
    }
    // Some compatible endpoints ignore stream=true and send one JSON object.
    var sawEvents = false
    while (true) {
        val line = src.readUtf8Line() ?: break
        val trimmed = line.trim().removePrefix("\uFEFF")
        if (trimmed.startsWith("{") && !sawEvents) {
            accept(trimmed + "\n" + src.readUtf8())
            break
        }
        if (!trimmed.startsWith("data:")) continue
        sawEvents = true
        val data = trimmed.substring(5).trim()
        if (data == "[DONE]") { ended = true; break }
        if (data.isEmpty()) continue
        accept(data)
    }
    if (sawEvents && !ended) throw IOException("连接提前中断，已保留收到的内容。")
    if (answer.isBlank()) throw IOException("没有收到模型正文，请检查接口是否支持对话。")
    return answer.toString()
}

internal class ModelApi(private val client: OkHttpClient = OkHttpClient.Builder()
    .followRedirects(false).retryOnConnectionFailure(false)
    .connectTimeout(25, TimeUnit.SECONDS).readTimeout(6, TimeUnit.MINUTES)
    .callTimeout(12, TimeUnit.MINUTES).build()) {

    suspend fun send(config: ModelConfig, messages: List<Message>, stream: Boolean = false,
                     onText: (String) -> Unit = {}): String =
        execute(config, "chat/completions", asRequest(config.model, messages, stream)) { parseAnswer(it, onText) }

    suspend fun embed(config: ModelConfig, texts: List<String>): List<FloatArray> {
        val body = JSONObject().put("model", config.embedding).put("input", JSONArray(texts))
        return execute(config, "embeddings", body) {
            val rows = JSONObject(it.string()).getJSONArray("data")
            require(rows.length() == texts.size) { "向量数量与输入不一致。" }
            val result = arrayOfNulls<FloatArray>(rows.length())
            repeat(rows.length()) { i ->
                val obj = rows.getJSONObject(i)
                val vec = obj.getJSONArray("embedding")
                require(vec.length() in 1..8192) { "不支持的向量长度。" }
                val pos = obj.optInt("index", i)
                result[pos] = FloatArray(vec.length()) { n -> vec.getDouble(n).toFloat() }
            }
            result.map { requireNotNull(it) }
        }
    }

    private suspend fun <T> execute(cfg: ModelConfig, path: String, body: JSONObject, parse: (ResponseBody) -> T): T =
        withContext(Dispatchers.IO) {
            val request = Request.Builder().url(endpoint(cfg.url, path))
                .post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
                .apply { if (cfg.key.isNotBlank()) header("Authorization","Bearer " + cfg.key.trim()) }
                .build()
            val call = client.newCall(request)
            // Keep cancellation coupled to the call even while a socket is waiting.
            suspendCancellableCoroutine { cont ->
                cont.invokeOnCancellation { call.cancel() }
                try {
                    call.execute().use { response ->
                        if (!response.isSuccessful) {
                            val hint = when (response.code) {
                                401,403 -> "请检查密钥和访问权限。"
                                404 -> "请检查接口地址和模型名。"
                                429 -> "请求过于频繁或额度不足。"
                                400,413,422 -> "请检查输入长度、图片支持和模型参数。"
                                else -> "请稍后重试。"
                            }
                            throw IOException("模型服务返回 ${response.code}，$hint")
                        }
                        cont.resumeWith(Result.success(parse(requireNotNull(response.body))))
                    }
                } catch (e: Exception) {
                    if (cont.isActive) cont.resumeWith(Result.failure(e))
                }
            }
        }
}
