package org.deeptutor.lite

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class LocalSettings(context: Context) {
    val prefs = context.getSharedPreferences("lite", Context.MODE_PRIVATE)
    private val alias = "lite.api.v1"
    private fun key(): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return gen.generateKey()
    }

    private fun protect(name: String, value: String): String {
        if (value.isEmpty()) return ""
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(name.toByteArray())
        return Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()))
    }

    private fun read(name: String): String {
        val text = prefs.getString(name, "").orEmpty()
        if (text.isEmpty()) return ""
        return runCatching {
            val bytes = Base64.getDecoder().decode(text)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
            cipher.updateAAD(name.toByteArray())
            String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
        }.getOrDefault("")
    }

    fun readConfig() = ModelConfig(
        prefs.getString("url", null) ?: ModelConfig().url,
        prefs.getString("model", "").orEmpty(), read("key"), read("miner"),
        prefs.getString("parser", "pipeline").orEmpty(), prefs.getString("embedding", "").orEmpty()
    )

    fun save(config: ModelConfig) {
        endpoint(config.url)
        val editor = prefs.edit()
            .putString("url", config.url).putString("model", config.model)
            .putString("embedding", config.embedding)
            .putString("key", protect("key", config.key))
            .putString("miner", protect("miner", config.minerToken))
            .putString("parser", config.minerModel)
        check(editor.commit()) { "未能保存设置，请检查可用空间。" }
    }
}
