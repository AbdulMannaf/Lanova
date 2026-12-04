package com.lanova.host.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.Query

@Dao
interface StorageDao {
    @Query("SELECT * FROM volumes ORDER BY addedAt")
    suspend fun volumes(): List<VolumeEntity>

    @Insert
    suspend fun insert(v: VolumeEntity)

    @Query("DELETE FROM volumes WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM user_scopes WHERE kind = 'path' AND (path = :id OR path LIKE :prefix)")
    suspend fun deleteScopesFor(id: String, prefix: String)

    // ── stars (paths are "volumeId:rel"; prefix matches use substr, never LIKE, so % and _ in names are literal) ──
    @Query("SELECT path FROM stars WHERE userId = :userId")
    suspend fun stars(userId: Long): List<String>

    @Insert(onConflict = androidx.room.OnConflictStrategy.IGNORE)
    suspend fun insertStars(s: List<StarEntity>)

    @Query("DELETE FROM stars WHERE userId = :userId AND path = :path")
    suspend fun deleteStar(userId: Long, path: String)

    @Query("SELECT * FROM stars WHERE path = :p OR substr(path, 1, length(:p) + 1) = :p || '/'")
    suspend fun starsUnder(p: String): List<StarEntity>

    @Query("DELETE FROM stars WHERE path = :p OR substr(path, 1, length(:p) + 1) = :p || '/'")
    suspend fun deleteStarsUnder(p: String)

    /** Keeps every user's stars attached to a renamed or moved item. */
    @androidx.room.Transaction
    suspend fun moveStars(from: String, to: String) {
        val moved = starsUnder(from)
        if (moved.isEmpty()) return
        deleteStarsUnder(from)
        insertStars(moved.map { it.copy(path = to + it.path.substring(from.length)) })
    }
}
