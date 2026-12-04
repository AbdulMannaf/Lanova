package com.lanova.host.files

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.media.ExifInterface
import java.io.IOException
import java.io.InputStream

/** Decodes a small version of an image for duplicate scans; throws when it cannot (the file is then skipped). */
fun interface ImageSampler {
    /** [open] gives a fresh stream from the start of the file on every call. */
    fun sample(open: () -> InputStream): SampledImage
}

/** BitmapFactory with `inSampleSize`, so even a 100 MP photo needs only a few MB. */
object AndroidImageSampler : ImageSampler {
    private const val SIDE = 512
    private const val MIN_KEPT_SIDE = 64
    private const val MAX_SAMPLED = 4_000_000L
    private val EXIF_TYPES = setOf("image/jpeg", "image/heic", "image/heif", "image/webp")

    override fun sample(open: () -> InputStream): SampledImage {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open().use { BitmapFactory.decodeStream(it, null, bounds) }
        val w = bounds.outWidth
        val h = bounds.outHeight
        if (w <= 0 || h <= 0) throw IOException("Not a supported image")
        if (w.toLong() * h > DuplicateMath.MAX_PIXELS) throw IOException("Image is too large")
        val orientation = if (bounds.outMimeType in EXIF_TYPES) exifOrientation(open) else 1
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize(w, h)
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
            inScaled = false
        }
        val bmp = open().use { BitmapFactory.decodeStream(it, null, opts) } ?: throw IOException("Image could not be decoded")
        try {
            val px = IntArray(bmp.width * bmp.height)
            bmp.getPixels(px, 0, bmp.width, 0, 0, bmp.width, bmp.height)
            return SampledImage(bmp.width, bmp.height, px, orientation, w, h)
        } finally {
            bmp.recycle()
        }
    }

    /** Power of two: keeps the long side at 512 px and the short side at 64 px or more, within 4 MP. */
    internal fun sampleSize(w: Int, h: Int): Int {
        var s = 1
        while (
            (maxOf(w, h) / (s * 2) >= SIDE && minOf(w, h) / (s * 2) >= MIN_KEPT_SIDE) ||
            (w / s).toLong() * (h / s) > MAX_SAMPLED
        ) s *= 2
        return s
    }

    private fun exifOrientation(open: () -> InputStream): Int = runCatching {
        open().use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) }
    }.getOrDefault(1).takeIf { it in 1..8 } ?: 1
}
