package org.deeptutor.lite

import android.content.Context
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.InputStream
import java.io.OutputStream

data class Book(val id: String, val title: String, val pages: Int)
data class Passage(val title: String, val page: Int, val text: String)

/** Blocking operations. Call from an IO dispatcher, including [books]. */
class KnowledgeStore(context: Context) {
    private val app = context.applicationContext
    private val library = KnowledgeLibrary(File(app.filesDir, "library")) { pdf ->
        ParcelFileDescriptor.open(pdf, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
            PdfRenderer(fd).use { it.pageCount }
        }
    }

    fun books(): List<Book> = library.books()
    fun importPack(input: InputStream): Int = library.importPack(input)
    fun exportPack(id: String, output: OutputStream) = library.exportPack(id, output)
    fun remove(id: String) = library.remove(id)
    fun pdf(id: String): File = library.pdf(id)
    fun search(id: String, query: String, limit: Int = 5): List<Passage> = library.search(id, query, limit)
    fun imageFiles(id: String, page: Int): List<File> = library.imageFiles(id, page)
    fun pageText(id: String, page: Int): String = library.pageText(id, page)

    fun parsePdf(
        input: InputStream, name: String, token: String, model: String,
        onProgress: (String) -> Unit
    ): Book = KnowledgeMinerU(app, library).parse(input, name, token, model, onProgress)
}
