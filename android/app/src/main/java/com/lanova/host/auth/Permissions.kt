package com.lanova.host.auth

/** Stable permission ids, identical to the desktop host (desktop/internal/auth/permissions.go). Never shown to users. */
object Perm {
    const val BROWSE = "files.browse"
    const val READ = "files.read"
    const val DOWNLOAD = "files.download"
    const val UPLOAD = "files.upload"
    const val CREATE = "files.create"
    const val RENAME = "files.rename"
    const val COPY = "files.copy"
    const val MOVE = "files.move"
    const val TRASH = "files.trash"
    const val DELETE_PERMANENT = "files.deletePermanent"
    const val RESTORE = "files.restore"
    const val ARCHIVE = "files.archive"
    const val EXTRACT = "files.extract"
    const val STAR = "files.star"
    const val DEVICES_MANAGE = "devices.manage"
    const val ACTIVITY_VIEW_ALL = "activity.viewAll"

    /** Display order. */
    val ALL = listOf(
        BROWSE, READ, DOWNLOAD, UPLOAD, CREATE, RENAME, COPY, MOVE, TRASH, DELETE_PERMANENT, RESTORE,
        ARCHIVE, EXTRACT, STAR, DEVICES_MANAGE, ACTIVITY_VIEW_ALL,
    )
    val FILES = ALL.filter { it.startsWith("files.") }
    val ADMIN = ALL - FILES.toSet()

    /** Without any of these a user is read-only. */
    val WRITE = setOf(UPLOAD, CREATE, RENAME, COPY, MOVE, TRASH, DELETE_PERMANENT, RESTORE, ARCHIVE, EXTRACT)

    fun isKnown(p: String) = p in ALL
}

/** Built-in roles created on first start; names are editable display names (same as desktop). */
internal data class BuiltinRole(val slug: String, val name: String, val description: String, val perms: List<String>)

internal val BUILTIN_ROLES = listOf(
    BuiltinRole("administrator", "Administrator", "Full access to files and host administration.", Perm.ALL),
    BuiltinRole(
        "editor", "Editor", "Browse, upload, change and delete files.",
        listOf(Perm.BROWSE, Perm.READ, Perm.DOWNLOAD, Perm.UPLOAD, Perm.CREATE, Perm.RENAME, Perm.COPY, Perm.MOVE, Perm.TRASH, Perm.RESTORE, Perm.ARCHIVE, Perm.EXTRACT, Perm.STAR),
    ),
    BuiltinRole("viewer", "Viewer", "Browse, preview and download files.", listOf(Perm.BROWSE, Perm.READ, Perm.DOWNLOAD, Perm.STAR)),
)
