package org.deeptutor.lite

import android.content.Context
import android.graphics.*
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun Bitmap.toJpeg(): ByteArray = ByteArrayOutputStream().use {
    check(compress(Bitmap.CompressFormat.JPEG,90,it))
    it.toByteArray()
}

internal suspend fun readPhoto(ctx: Context, uri: Uri) = withContext(Dispatchers.IO) {
    val img = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver,uri)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val w = info.size.width
        val h = info.size.height
        val scale = 1600.0 / maxOf(w,h)
        if (scale < 1) decoder.setTargetSize(maxOf(1,(w*scale).toInt()),maxOf(1,(h*scale).toInt()))
    }
    val output = Bitmap.createBitmap(img.width,img.height,Bitmap.Config.ARGB_8888)
    Canvas(output).apply { drawColor(Color.WHITE); drawBitmap(img,0f,0f,null) }
    output.toJpeg()
}

internal suspend fun renderPage(file: File, page: Int): Bitmap = withContext(Dispatchers.IO) {
    ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
        PdfRenderer(fd).use { pdf ->
            require(page in 1..pdf.pageCount) { "页码超出教材范围。" }
            pdf.openPage(page-1).use { p ->
                val scale = 2000.0 / maxOf(p.width,p.height)
                Bitmap.createBitmap(maxOf(1,(p.width*scale).toInt()),maxOf(1,(p.height*scale).toInt()),Bitmap.Config.ARGB_8888)
                    .also {
                        it.eraseColor(Color.WHITE)
                        p.render(it,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    }
            }
        }
    }
}
suspend fun pageImage(file: File,page: Int): ByteArray = withContext(Dispatchers.IO) {
    renderPage(file,page).toJpeg()
}
