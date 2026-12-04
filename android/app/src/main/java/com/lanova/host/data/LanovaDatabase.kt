package com.lanova.host.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/**
 * App database. Every schema change bumps [version] and adds a Migration (or an AutoMigration)
 * so data survives app updates; schemas are exported to app/schemas/ and committed.
 * Destructive migration is never enabled.
 */
@Database(
    version = 5,
    exportSchema = true,
    entities = [
        UserEntity::class, RoleEntity::class, RolePermissionEntity::class, UserRoleEntity::class,
        UserScopeEntity::class, SessionEntity::class, LoginAttemptEntity::class, PermissionLabelEntity::class,
        VolumeEntity::class, StarEntity::class, TrashEntity::class, ActivityEntity::class, BlockedIpEntity::class,
        SettingEntity::class,
    ],
)
abstract class LanovaDatabase : RoomDatabase() {
    abstract fun auth(): AuthDao
    abstract fun storage(): StorageDao
    abstract fun history(): HistoryDao
    abstract fun settings(): SettingsDao
    abstract fun backup(): BackupDao

    companion object {
        /** v2 (stage 4): SAF grants for picked folders and removable volumes. */
        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("CREATE TABLE IF NOT EXISTS `volumes` (`id` TEXT NOT NULL, `kind` TEXT NOT NULL, `name` TEXT NOT NULL, `treeUri` TEXT NOT NULL, `addedAt` INTEGER NOT NULL, PRIMARY KEY(`id`))")
            }
        }
        /** v3 (stage 5): starred items. */
        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("CREATE TABLE IF NOT EXISTS `stars` (`userId` INTEGER NOT NULL, `path` TEXT NOT NULL, PRIMARY KEY(`userId`, `path`), FOREIGN KEY(`userId`) REFERENCES `users`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE )")
            }
        }
        /** v4 (stage 6): trash index, activity history, blocked addresses. */
        val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("CREATE TABLE IF NOT EXISTS `trash` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `userId` INTEGER, `volumeId` TEXT NOT NULL, `originalRel` TEXT NOT NULL, `trashRel` TEXT NOT NULL, `name` TEXT NOT NULL, `isDir` INTEGER NOT NULL, `size` INTEGER NOT NULL, `deletedAt` INTEGER NOT NULL)")
                db.execSQL("CREATE INDEX IF NOT EXISTS `index_trash_userId` ON `trash` (`userId`)")
                db.execSQL("CREATE TABLE IF NOT EXISTS `activity` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `at` INTEGER NOT NULL, `type` TEXT NOT NULL, `userId` INTEGER, `actor` TEXT NOT NULL, `message` TEXT NOT NULL, `details` TEXT NOT NULL, `itemPath` TEXT NOT NULL, `itemIsDir` INTEGER NOT NULL, `ip` TEXT NOT NULL)")
                db.execSQL("CREATE INDEX IF NOT EXISTS `index_activity_userId` ON `activity` (`userId`)")
                db.execSQL("CREATE INDEX IF NOT EXISTS `index_activity_type` ON `activity` (`type`)")
                db.execSQL("CREATE TABLE IF NOT EXISTS `blocked_ips` (`ip` TEXT NOT NULL, `blockedAt` INTEGER NOT NULL, PRIMARY KEY(`ip`))")
            }
        }
        /** v5 (stage 7): settings. */
        val MIGRATION_4_5 = object : Migration(4, 5) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("CREATE TABLE IF NOT EXISTS `settings` (`key` TEXT NOT NULL, `value` TEXT NOT NULL, PRIMARY KEY(`key`))")
            }
        }
        val MIGRATIONS = arrayOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5)

        fun open(ctx: Context): LanovaDatabase =
            Room.databaseBuilder(ctx.applicationContext, LanovaDatabase::class.java, "lanova.db").addMigrations(*MIGRATIONS).build()
    }
}
