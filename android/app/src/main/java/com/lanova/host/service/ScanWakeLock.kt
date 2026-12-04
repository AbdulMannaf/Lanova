package com.lanova.host.service

import android.content.Context
import android.os.PowerManager
import com.lanova.host.files.ScanWake

/** Partial wake lock for running duplicate scans and background tasks (one instance each). Always taken with a timeout, so nothing can leave it held. */
class ScanWakeLock(ctx: Context, tag: String = "lanova:duplicates") : ScanWake {
    private val lock = ctx.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, tag).apply { setReferenceCounted(false) }

    override fun hold(timeoutMs: Long) = lock.acquire(timeoutMs)
    override fun release() { if (lock.isHeld) lock.release() }
}
