package com.lanova.host.files

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.cos
import kotlin.math.sin

class DuplicateMathTest {
    private fun image(w: Int, h: Int, orientation: Int = 1, f: (Double, Double) -> Int) =
        SampledImage(w, h, IntArray(w * h) { f((it % w + 0.5) / w, (it / w + 0.5) / h) }, orientation)

    private fun grey(v: Double): Int = v.toInt().coerceIn(0, 255).let { (255 shl 24) or (it shl 16) or (it shl 8) or it }
    private fun scene(x: Double, y: Double) = 120 + 70 * sin(9 * x + 2 * y) + 45 * cos(11 * y - 3 * x)
    private fun other(x: Double, y: Double) = 120 + 70 * cos(17 * x * y + 5 * y) + 45 * sin(23 * x - 2)
    private fun print(i: SampledImage) = DuplicateMath.fingerprint(i)!!
    private val original = print(image(400, 300) { x, y -> grey(scene(x, y)) })

    @Test fun resizedAndBrighterCopiesMatch() {
        val small = print(image(160, 120) { x, y -> grey(scene(x, y)) })
        val brighter = print(image(400, 300) { x, y -> grey(scene(x, y) + 12) })
        assertTrue(original.matches(small))
        assertTrue(original.matches(brighter))
        assertTrue(original.similarity(small) >= 91)
        assertEquals(100, original.similarity(original))
    }

    @Test fun differentImageColourOrAspectDoesNotMatch() {
        assertFalse(original.matches(print(image(400, 300) { x, y -> grey(other(x, y)) })))
        val muchBrighter = print(image(400, 300) { x, y -> grey(scene(x, y) * 0.5 + 125) })
        assertFalse(original.matches(muchBrighter))
        assertFalse(original.matches(print(image(400, 400) { x, y -> grey(scene(x, y)) })))
        assertTrue(original.matches(print(image(400, 285) { x, y -> grey(scene(x, y)) }))) // 5 %
    }

    @Test fun flatAndTinyImagesAreNotCompared() {
        assertNull(DuplicateMath.fingerprint(image(100, 100) { _, _ -> grey(200.0) }))
        assertNull(DuplicateMath.fingerprint(image(100, 100) { x, _ -> grey(100 + 10 * x) }))
        assertNull(DuplicateMath.fingerprint(image(8, 100) { x, y -> grey(scene(x, y)) }))
        assertNotNull(DuplicateMath.fingerprint(image(100, 100) { x, _ -> grey(100 + 20 * x) }))
    }

    @Test fun bitLayout() {
        // Darker to the right: every horizontal bit, no vertical one.
        val right = print(image(72, 72) { x, _ -> grey(250 - 240 * x) })
        assertEquals(-1L, right.h)
        assertEquals(0L, right.v)
        val down = print(image(72, 72) { _, y -> grey(250 - 240 * y) })
        assertEquals(0L, down.h)
        assertEquals(-1L, down.v)
    }

    @Test fun transparencyIsWhite() {
        val transparentBlack = print(image(90, 80) { x, y -> if (x < 0.5) 0 else grey(scene(x, y)) })
        val white = print(image(90, 80) { x, y -> if (x < 0.5) grey(255.0) else grey(scene(x, y)) })
        assertEquals(0, white.distance(transparentBlack))
        assertEquals(white.r, transparentBlack.r, 0.001)
    }

    @Test fun orientation() {
        // 1 2 3
        // 4 5 6
        val p = intArrayOf(1, 2, 3, 4, 5, 6)
        val expected = mapOf(
            1 to listOf(1, 2, 3, 4, 5, 6), 2 to listOf(3, 2, 1, 6, 5, 4), 3 to listOf(6, 5, 4, 3, 2, 1), 4 to listOf(4, 5, 6, 1, 2, 3),
            5 to listOf(1, 4, 2, 5, 3, 6), 6 to listOf(4, 1, 5, 2, 6, 3), 7 to listOf(6, 3, 5, 2, 4, 1), 8 to listOf(3, 6, 2, 5, 1, 4),
        )
        expected.forEach { (o, e) -> assertArrayEquals("orientation $o", e.toIntArray(), DuplicateMath.orient(p, 3, 2, o)) }
        // Stored turned 90 degrees counter-clockwise, shown upright with orientation 6.
        val turned = print(image(300, 400, 6) { x, y -> grey(scene(1 - y, x)) })
        assertEquals(400 to 300, turned.width to turned.height)
        assertTrue(original.matches(turned))
    }

    @Test fun groupsDoNotChain() {
        fun fp(bits: Int) = Fingerprint((1L shl bits) - 1, 0, 100.0, 100.0, 100.0, 100, 100)
        val prints = listOf(fp(0), fp(10), fp(20), fp(31)) // neighbours are within 12 bits, the ends are not
        var steps = 0
        val groups = DuplicateMath.groupVisual(prints, { it }) { steps++ }
        assertEquals(listOf(listOf(prints[0], prints[1]), listOf(prints[2], prints[3])), groups)
        assertEquals(4, steps)
        assertTrue(fp(0).matches(fp(12)))
        assertFalse(fp(0).matches(fp(13)))
        assertEquals(91, fp(0).similarity(fp(12)))
    }

    @Test fun sampleSizeKeepsMemorySmall() {
        assertEquals(1, AndroidImageSampler.sampleSize(800, 600))
        assertEquals(4, AndroidImageSampler.sampleSize(4000, 3000))
        for ((w, h) in listOf(12_000 to 8_000, 1_500_000 to 66, 10_000 to 10_000, 20_000 to 100)) {
            val s = AndroidImageSampler.sampleSize(w, h)
            assertTrue("$w x $h / $s", (w / s).toLong() * (h / s) <= 4_000_000)
        }
    }
}
