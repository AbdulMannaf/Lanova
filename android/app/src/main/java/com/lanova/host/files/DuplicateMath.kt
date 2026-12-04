package com.lanova.host.files

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/** A small ARGB image (not premultiplied) as decoded: EXIF orientation not applied yet. */
class SampledImage(
    val width: Int,
    val height: Int,
    val argb: IntArray,
    /** EXIF orientation 1-8. */
    val orientation: Int = 1,
    /** Size of the original image, before orientation. */
    val fullWidth: Int = width,
    val fullHeight: Int = height,
)

/** 64 horizontal and 64 vertical differences, the mean colour and the displayed size (docs/API.md "Duplicate scans"). */
class Fingerprint(val h: Long, val v: Long, val r: Double, val g: Double, val b: Double, val width: Int, val height: Int) {
    val pixels: Long get() = width.toLong() * height

    /** Differing bits, 0-128. */
    fun distance(o: Fingerprint): Int = java.lang.Long.bitCount(h xor o.h) + java.lang.Long.bitCount(v xor o.v)

    fun similarity(o: Fingerprint): Int = (100 * (1 - distance(o) / 128.0)).roundToInt()

    fun matches(o: Fingerprint): Boolean {
        if (distance(o) > DuplicateMath.MAX_BITS) return false
        val a = width.toDouble() / height
        val c = o.width.toDouble() / o.height
        if (abs(a - c) / max(a, c) > DuplicateMath.MAX_ASPECT_DIFF) return false
        return maxOf(abs(r - o.r), abs(g - o.g), abs(b - o.b)) <= DuplicateMath.MAX_COLOR_DIFF
    }
}

/** Fingerprint and grouping rules: part of the API contract, identical to desktop/internal/dups. No Android types. */
object DuplicateMath {
    const val MAX_PIXELS = 100_000_000L
    const val MAX_BITS = 12
    const val MAX_ASPECT_DIFF = 0.06
    const val MAX_COLOR_DIFF = 28.0
    private const val MIN_SIDE = 9
    private const val MIN_GREY_SPAN = 12.0
    private const val BIT_DELTA = 2.0

    /** Null when the image is too small or too uniform to compare. */
    fun fingerprint(img: SampledImage): Fingerprint? {
        val swap = img.orientation in 5..8
        val w = if (swap) img.height else img.width
        val h = if (swap) img.width else img.height
        if (w < MIN_SIDE || h < MIN_SIDE) return null
        val px = orient(flatten(img.argb), img.width, img.height, img.orientation)
        val a = boxGrey(px, w, h, 9, 8)
        if (a.max() - a.min() < MIN_GREY_SPAN) return null
        val c = boxGrey(px, w, h, 8, 9)
        var hBits = 0L
        var vBits = 0L
        for (y in 0 until 8) for (x in 0 until 8) {
            if (a[y * 9 + x] - a[y * 9 + x + 1] > BIT_DELTA) hBits = hBits or (1L shl (y * 8 + x))
            if (c[y * 8 + x] - c[(y + 1) * 8 + x] > BIT_DELTA) vBits = vBits or (1L shl (y * 8 + x))
        }
        var r = 0L
        var g = 0L
        var b = 0L
        for (p in px) {
            r += (p shr 16) and 255
            g += (p shr 8) and 255
            b += p and 255
        }
        val n = px.size.toDouble()
        return Fingerprint(
            hBits, vBits, r / n, g / n, b / n,
            if (swap) img.fullHeight else img.fullWidth, if (swap) img.fullWidth else img.fullHeight,
        )
    }

    /** Composites on white. */
    private fun flatten(argb: IntArray): IntArray = IntArray(argb.size) { i ->
        val p = argb[i]
        val a = p ushr 24
        fun over(shift: Int) = ((((p shr shift) and 255) * a + 255 * (255 - a) + 127) / 255) shl shift
        if (a == 255) p and 0xffffff else over(16) or over(8) or over(0)
    }

    /** Applies an EXIF orientation to a w x h image. */
    internal fun orient(p: IntArray, w: Int, h: Int, o: Int): IntArray {
        if (o !in 2..8) return p
        val qw = if (o >= 5) h else w
        val qh = if (o >= 5) w else h
        val out = IntArray(p.size)
        for (y in 0 until qh) for (x in 0 until qw) {
            out[y * qw + x] = when (o) {
                2 -> p[y * w + w - 1 - x]
                3 -> p[(h - 1 - y) * w + w - 1 - x]
                4 -> p[(h - 1 - y) * w + x]
                5 -> p[x * w + y]
                6 -> p[(h - 1 - x) * w + y]
                7 -> p[(h - 1 - x) * w + w - 1 - y]
                else -> p[x * w + w - 1 - y]
            }
        }
        return out
    }

    private fun boxGrey(p: IntArray, w: Int, h: Int, cols: Int, rows: Int): DoubleArray {
        val out = DoubleArray(cols * rows)
        for (cy in 0 until rows) for (cx in 0 until cols) {
            val y0 = cy * h / rows
            val y1 = (cy + 1) * h / rows
            val x0 = cx * w / cols
            val x1 = (cx + 1) * w / cols
            var sum = 0.0
            for (y in y0 until y1) for (x in x0 until x1) {
                val c = p[y * w + x]
                sum += 0.299 * ((c shr 16) and 255) + 0.587 * ((c shr 8) and 255) + 0.114 * (c and 255)
            }
            out[cy * cols + cx] = sum / ((y1 - y0) * (x1 - x0))
        }
        return out
    }

    /**
     * Groups [items] (sorted best first): every member matches the first item of its group directly, and each
     * item joins at most one group. [onItem] runs before each item (progress, pause, cancel).
     */
    inline fun <T> groupVisual(items: List<T>, print: (T) -> Fingerprint, onItem: () -> Unit): List<List<T>> {
        val prints = items.map(print)
        val used = BooleanArray(items.size)
        val out = mutableListOf<List<T>>()
        for (i in items.indices) {
            onItem()
            if (used[i]) continue
            val members = mutableListOf(items[i])
            for (k in i + 1 until items.size) {
                if (used[k] || !prints[i].matches(prints[k])) continue
                used[k] = true
                members += items[k]
            }
            if (members.size > 1) out += members
        }
        return out
    }
}
