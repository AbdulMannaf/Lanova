package com.lanova.host.files

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Mirrors desktop/internal/files/sniff_test.go cases. */
class FileSnifferTest {
    private fun b(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }
    private fun s(x: String) = ByteArray(x.length) { x[it].code.toByte() }
    private fun ftyp(brand: String) = b(0, 0, 0, 0x18) + s("ftyp$brand") + ByteArray(8)

    @Test fun signatureTable() {
        val cases = listOf(
            b(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A) to ("image/png" to "png"),
            b(0xFF, 0xD8, 0xFF, 0xE0) to ("image/jpeg" to "jpg"),
            s("GIF89a") to ("image/gif" to "gif"),
            s("RIFF\u0000\u0000\u0000\u0000WEBP") to ("image/webp" to "webp"),
            s("RIFF\u0000\u0000\u0000\u0000WAVE") to ("audio/wav" to "wav"),
            s("RIFF\u0000\u0000\u0000\u0000AVI ") to ("video/x-msvideo" to "avi"),
            s("BM....") to ("image/bmp" to "bmp"),
            b(0, 0, 1, 0, 1) to ("image/x-icon" to "ico"),
            s("II*\u0000") to ("image/tiff" to "tif"),
            s("MM\u0000*") to ("image/tiff" to "tif"),
            ftyp("heic") to ("image/heic" to "heic"),
            ftyp("mif1") to ("image/heic" to "heic"),
            ftyp("avif") to ("image/avif" to "avif"),
            ftyp("qt  ") to ("video/quicktime" to "mov"),
            ftyp("M4A ") to ("audio/mp4" to "m4a"),
            ftyp("3gp5") to ("video/3gpp" to "3gp"),
            ftyp("isom") to ("video/mp4" to "mp4"),
            s("%PDF-1.7") to ("application/pdf" to "pdf"),
            s("PK\u0003\u0004") to ("application/zip" to "zip"),
            b(0x1F, 0x8B, 8) to ("application/gzip" to "gz"),
            b(0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C) to ("application/x-7z-compressed" to "7z"),
            s("Rar!\u001a\u0007\u0000") to ("application/vnd.rar" to "rar"),
            (ByteArray(257) + s("ustar")) to ("application/x-tar" to "tar"),
            s("BZh9") to ("application/x-bzip2" to "bz2"),
            b(0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00) to ("application/x-xz" to "xz"),
            s("ID3\u0004") to ("audio/mpeg" to "mp3"),
            b(0xFF, 0xFB, 0x90) to ("audio/mpeg" to "mp3"),
            s("fLaC") to ("audio/flac" to "flac"),
            s("OggS") to ("audio/ogg" to "ogg"),
            b(0x1A, 0x45, 0xDF, 0xA3) to ("video/x-matroska" to "mkv"),
            s("SQLite format 3\u0000") to ("application/vnd.sqlite3" to "db"),
            b(0x7F, 0x45, 0x4C, 0x46) to ("application/x-elf" to "so"),
            s("MZ\u0090\u0000") to ("application/vnd.microsoft.portable-executable" to "exe"),
            b(0xCA, 0xFE, 0xBA, 0xBE) to ("application/java-vm" to "class"),
            s("\u0000asm") to ("application/wasm" to "wasm"),
            s("wOFF") to ("font/woff" to "woff"),
            s("wOF2") to ("font/woff2" to "woff2"),
            b(0, 1, 0, 0) to ("font/ttf" to "ttf"),
            s("OTTO") to ("font/otf" to "otf"),
            s("8BPS") to ("image/vnd.adobe.photoshop" to "psd"),
        )
        for ((head, want) in cases) {
            val t = FileSniffer.detect(head, "unknownext")
            assertEquals(want.first, t.mimeType)
            assertEquals(want.first, want.second, t.detectedExtension)
            assertFalse(t.extensionMatches)
            assertFalse(t.text)
            // The detected extension itself always matches.
            val ok = FileSniffer.detect(head, want.second)
            assertTrue(want.first, ok.extensionMatches)
            assertNull(ok.detectedExtension)
        }
    }

    @Test fun mismatches() {
        val png = b(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        FileSniffer.detect(png, "txt").let { assertFalse(it.extensionMatches); assertEquals("png", it.detectedExtension) }
        FileSniffer.detect(s("hello"), "png").let { assertFalse(it.extensionMatches); assertEquals("txt", it.detectedExtension); assertTrue(it.text) }
        FileSniffer.detect(s("PK\u0003\u0004"), "docx").let { assertTrue(it.extensionMatches); assertNull(it.detectedExtension) }
        FileSniffer.detect(s("PK\u0003\u0004"), "JAR").let { assertTrue(it.extensionMatches) }
        FileSniffer.detect(b(0x1A, 0x45, 0xDF, 0xA3), "webm").let { assertTrue(it.extensionMatches) }
        FileSniffer.detect(s("OggS"), "opus").let { assertTrue(it.extensionMatches) }
        FileSniffer.detect(b(0xFF, 0xD8, 0xFF), "jfif").let { assertTrue(it.extensionMatches) }
    }

    @Test fun textAndBinary() {
        FileSniffer.detect(s("plain"), "md").let { assertTrue(it.text); assertTrue(it.extensionMatches); assertEquals("text/plain", it.mimeType) }
        FileSniffer.detect(s("plain"), "").let { assertTrue(it.extensionMatches) }
        for (e in listOf("bin", "o", "db")) assertTrue(e, FileSniffer.detect(s("plain"), e).extensionMatches)
        FileSniffer.detect("﻿hé ✓".toByteArray(), "txt").let { assertTrue(it.text) }
        for (h in listOf(b(0xFF, 0xFE, 0x68, 0, 0x69, 0), b(0xFE, 0xFF, 0, 0x68, 0, 0x69))) FileSniffer.detect(h, "txt").let { // UTF-16 LE/BE with BOM
            assertTrue(it.text); assertEquals("text/plain", it.mimeType); assertTrue(it.extensionMatches); assertNull(it.detectedExtension)
        }
        FileSniffer.detect(s("  <svg xmlns='x'></svg>"), "svg").let { assertEquals("image/svg+xml", it.mimeType); assertTrue(it.extensionMatches) }
        FileSniffer.detect(s("<svg/>"), "png").let { assertEquals("svg", it.detectedExtension) }
        FileSniffer.detect(s("\n<!DOCTYPE html><p>"), "html").let { assertEquals("text/html", it.mimeType) }
        FileSniffer.detect(s("<html>"), "pdf").let { assertEquals("html", it.detectedExtension) }
        // A multi-byte character cut off at the end of the sample is still text.
        val cut = "é".repeat(2048).toByteArray().copyOf(4095)
        assertTrue(FileSniffer.detect(cut, "txt").text)
        // NUL or invalid UTF-8: unknown binary, extension cannot be judged.
        FileSniffer.detect(s("ab\u0000cd"), "txt").let { assertFalse(it.text); assertEquals("application/octet-stream", it.mimeType); assertTrue(it.extensionMatches); assertNull(it.detectedExtension) }
        assertFalse(FileSniffer.detect(b(0x61, 0xC3, 0x28), "txt").text)
        assertTrue(FileSniffer.detect(ByteArray(0), "txt").text)
    }
}
