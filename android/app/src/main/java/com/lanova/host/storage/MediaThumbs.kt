package com.lanova.host.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.media.MediaMetadataRetriever
import android.os.ParcelFileDescriptor
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

/** Thumbnails the platform's ThumbnailUtils does not cover (older Android versions, PDF). */
internal object MediaThumbs {
    /** Embedded cover art of an audio file, or a frame of a video, scaled to fit [size]. */
    fun frameOrCover(path: String, size: Int): Bitmap? {
        val r = MediaMetadataRetriever()
        return try {
            r.setDataSource(path)
            val art = r.embeddedPicture?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
            val bmp = art ?: r.getFrameAtTime(3_000_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC) ?: r.frameAtTime
            bmp?.let { fit(it, size) }
        } catch (_: Exception) {
            null
        } finally {
            runCatching { r.release() }
        }
    }

    /** First page of a PDF on a white background. */
    fun pdfFirstPage(f: File, size: Int): Bitmap? =
        ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
            PdfRenderer(fd).use { pdf ->
                if (pdf.pageCount == 0) return null
                pdf.openPage(0).use { page ->
                    val scale = size.toFloat() / max(page.width, page.height)
                    val w = max(1, (page.width * scale).roundToInt())
                    val h = max(1, (page.height * scale).roundToInt())
                    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(Color.WHITE)
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    bmp
                }
            }
        }

    private fun fit(b: Bitmap, size: Int): Bitmap {
        val longest = max(b.width, b.height)
        if (longest <= size) return b
        val s = size.toFloat() / longest
        val out = Bitmap.createScaledBitmap(b, max(1, (b.width * s).roundToInt()), max(1, (b.height * s).roundToInt()), true)
        if (out !== b) b.recycle()
        return out
    }
}
