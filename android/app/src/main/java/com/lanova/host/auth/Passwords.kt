package com.lanova.host.auth

import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * Argon2id in the same encoded format as the desktop host
 * (`$argon2id$v=19$m=..,t=..,p=..$salt$hash`, unpadded standard base64), so hashes are portable.
 * Phone parameters: 19 MiB, t=2, p=1 (OWASP minimum) to stay responsive on low-end devices;
 * verification reads the parameters from each hash.
 */
object Passwords {
    private const val MEMORY_KIB = 19 * 1024
    private const val ITERATIONS = 2
    private const val PARALLELISM = 1
    private const val KEY_LEN = 32
    private const val SALT_LEN = 16
    private val rng = SecureRandom()
    private val b64 = Base64.getEncoder().withoutPadding()
    private val b64d = Base64.getDecoder()

    fun hash(password: String): String {
        val salt = ByteArray(SALT_LEN).also(rng::nextBytes)
        val key = derive(password, salt, MEMORY_KIB, ITERATIONS, PARALLELISM, KEY_LEN)
        return "\$argon2id\$v=19\$m=$MEMORY_KIB,t=$ITERATIONS,p=$PARALLELISM\$${b64.encodeToString(salt)}\$${b64.encodeToString(key)}"
    }

    fun verify(encoded: String, password: String): Boolean {
        val parts = encoded.split('$')
        if (parts.size != 6 || parts[1] != "argon2id") return false
        val params = Regex("""m=(\d+),t=(\d+),p=(\d+)""").matchEntire(parts[3])?.groupValues ?: return false
        return runCatching {
            val salt = b64d.decode(parts[4])
            val want = b64d.decode(parts[5])
            val got = derive(password, salt, params[1].toInt(), params[2].toInt(), params[3].toInt(), want.size)
            MessageDigest.isEqual(got, want)
        }.getOrDefault(false)
    }

    /** Verified when a username does not exist, so timing does not reveal which usernames exist. */
    val dummyHash: String by lazy { hash("lanova-timing-equaliser") }

    private fun derive(pw: String, salt: ByteArray, memKiB: Int, t: Int, p: Int, len: Int): ByteArray {
        val params = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
            .withVersion(Argon2Parameters.ARGON2_VERSION_13)
            .withMemoryAsKB(memKiB).withIterations(t).withParallelism(p).withSalt(salt).build()
        val out = ByteArray(len)
        Argon2BytesGenerator().apply { init(params) }.generateBytes(pw.toByteArray(Charsets.UTF_8), out)
        return out
    }
}

internal object Tokens {
    private val rng = SecureRandom()
    fun random(bytes: Int): String = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(bytes).also(rng::nextBytes))
    fun sha256Hex(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }
}
