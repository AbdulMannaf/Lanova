package com.lanova.host.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query

@Dao
interface HistoryDao {
    // ── trash ──
    @Insert
    suspend fun insertTrash(t: TrashEntity): Long

    @Query("SELECT * FROM trash WHERE (:userId IS NULL OR userId = :userId) ORDER BY deletedAt DESC")
    suspend fun trash(userId: Long?): List<TrashEntity>

    @Query("SELECT * FROM trash WHERE id = :id")
    suspend fun trashEntry(id: Long): TrashEntity?

    @Query("DELETE FROM trash WHERE id = :id")
    suspend fun deleteTrash(id: Long)

    // ── activity ──
    @Insert
    suspend fun insertActivity(a: ActivityEntity): Long

    @Query("SELECT * FROM activity WHERE type LIKE 'file.%' AND (:userId IS NULL OR userId = :userId) ORDER BY id DESC LIMIT :limit")
    suspend fun fileEvents(userId: Long?, limit: Int): List<ActivityEntity>

    @Query("SELECT * FROM activity ORDER BY id DESC LIMIT :limit")
    suspend fun allEvents(limit: Int): List<ActivityEntity>

    @Query("SELECT * FROM activity WHERE id = :id")
    suspend fun event(id: Long): ActivityEntity?

    @Query("UPDATE activity SET details = :details WHERE id = :id")
    suspend fun setDetails(id: Long, details: String)

    @Query("DELETE FROM activity WHERE at < :before")
    suspend fun purgeActivity(before: Long)

    // ── blocked addresses ──
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun block(b: BlockedIpEntity)

    @Query("DELETE FROM blocked_ips WHERE ip = :ip")
    suspend fun unblock(ip: String)

    @Query("SELECT ip FROM blocked_ips")
    suspend fun blocked(): List<String>

    @Query("SELECT count(*) FROM blocked_ips WHERE ip = :ip")
    suspend fun isBlocked(ip: String): Int

    // ── sessions for the Devices page ──
    @Query("""SELECT s.id, s.userId, s.ip, s.userAgent, s.createdAt, s.lastSeenAt, s.revokedAt, u.username, u.displayName
        FROM sessions s JOIN users u ON u.id = s.userId WHERE s.lastSeenAt > :since ORDER BY s.lastSeenAt DESC LIMIT 200""")
    suspend fun recentSessions(since: Long): List<SessionRow>

    @Query("UPDATE sessions SET revokedAt = :now WHERE id = :id AND revokedAt IS NULL")
    suspend fun revokeSession(id: Long, now: Long)

    @Query("UPDATE sessions SET revokedAt = :now WHERE ip = :ip AND revokedAt IS NULL")
    suspend fun revokeIp(ip: String, now: Long)
}

data class SessionRow(
    val id: Long, val userId: Long, val ip: String, val userAgent: String, val createdAt: Long, val lastSeenAt: Long,
    val revokedAt: Long?, val username: String, val displayName: String,
)
