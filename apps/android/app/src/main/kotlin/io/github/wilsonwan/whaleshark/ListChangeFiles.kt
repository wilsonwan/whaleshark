package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

internal data class SavedList(val snapshot: DirectorySnapshot, val access: ListAccess?)

internal data class ListAccess(
    val server: String,
    val epoch: String,
    val manual: Boolean,
    val blocked: Set<String>,
    val onlineArchive: Set<String>,
)

internal fun DirectorySnapshot.listAccess(features: List<String>): ListAccess? {
    if (CHECKED_SESSION_LIST_WRITES !in features) return null
    val serverId = server ?: return null
    val epoch = cursor?.epoch ?: return null
    val blocked = mutableSetOf<String>()
    val online = mutableSetOf<String>()
    var uncertain = false
    for (entity in entities.values) {
        val session = entity.data as? EntityData.Session ?: continue
        if (session.archivedAt != null) continue
        if (session.move.blocksWriting) blocked.add(entity.id)
        if (session.hold != null || session.hasRunningSubagents) online.add(entity.id)
        if (session.parent == null) continue
        val above = parents(entity.id, ::parentOf)
        if (above == null || this.session(above.last()) == null) uncertain = true
        else online.addAll(above)
    }
    if (uncertain)
        for (entity in entities.values) if (entity.data is EntityData.Session) online.add(entity.id)
    return ListAccess(serverId, epoch, MANUAL_WAKE in features, blocked, online)
}

internal data class WaitingChange(
    val server: String,
    val revision: Cursor,
    val session: String,
    val action: RowAction,
    val at: Long,
    val until: Long?,
) {
    val property
        get() =
            when (action) {
                RowAction.PIN,
                RowAction.UNPIN -> "pin"
                RowAction.WAKE,
                RowAction.SNOOZE -> "snooze"
                RowAction.ARCHIVE -> "archive"
                else -> error("Not a list change")
            }

    fun holds(row: EntityData.Session) =
        when (action) {
            RowAction.PIN -> row.pinnedAt != null
            RowAction.UNPIN -> row.pinnedAt == null
            RowAction.WAKE,
            RowAction.SNOOZE -> row.snoozedUntil == until
            RowAction.ARCHIVE -> row.archivedAt != null
            else -> false
        }

    fun expired(now: Long) = until != null && until != UNTIL_WOKEN && until <= now

    fun apply(row: EntityData.Session) =
        when (action) {
            RowAction.PIN -> row.copy(pinnedAt = at)
            RowAction.UNPIN -> row.copy(pinnedAt = null)
            RowAction.SNOOZE,
            RowAction.WAKE -> row.copy(snoozedUntil = until)
            RowAction.ARCHIVE -> row.copy(archivedAt = at, snoozedUntil = null)
            else -> error("Not a list change")
        }

    fun call() =
        when (action) {
            RowAction.PIN,
            RowAction.UNPIN -> pinSession(session, action == RowAction.PIN, ifUnchanged = revision)
            RowAction.SNOOZE,
            RowAction.WAKE -> snoozeSession(session, until, ifUnchanged = revision)
            RowAction.ARCHIVE -> archiveSession(session, true, ifUnchanged = revision)
            else -> error("Not a list change")
        }
}

internal class ListChangeFiles(folder: () -> File) {
    private val folder by lazy { folder().resolve("session-list-changes") }

    private fun file(id: String) =
        folder.resolve(UUID.nameUUIDFromBytes(id.toByteArray()).toString())

    @Synchronized
    fun read(id: String): List<WaitingChange> {
        val file = file(id)
        if (!file.exists()) return emptyList()
        return DataInputStream(file.inputStream().buffered()).use { input ->
            require(input.readInt() == 1 && input.readUTF() == id)
            val size = input.readInt()
            require(size in 0..MAX_ENTITIES * 3)
            List(size) {
                    val change =
                        WaitingChange(
                            input.readUTF(),
                            Cursor(input.readUTF(), input.readLong()),
                            input.readUTF(),
                            RowAction.valueOf(input.readUTF()),
                            input.readLong(),
                            input.readLong().takeIf { it >= 0 },
                        )
                    require((change.action == RowAction.SNOOZE) == (change.until != null))
                    change.call()
                    change
                }
                .also { require(input.read() == -1) }
        }
    }

    @Synchronized
    fun write(id: String, entries: List<WaitingChange>, active: () -> Boolean) {
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException()
        val temporary = Files.createTempFile(folder.toPath(), "changes", ".tmp")
        try {
            temporary.toFile().outputStream().use { file ->
                val output = DataOutputStream(file.buffered())
                output.writeInt(1)
                output.writeUTF(id)
                output.writeInt(entries.size)
                for (entry in entries) {
                    output.writeUTF(entry.server)
                    output.writeUTF(entry.revision.epoch)
                    output.writeLong(entry.revision.seq)
                    output.writeUTF(entry.session)
                    output.writeUTF(entry.action.name)
                    output.writeLong(entry.at)
                    output.writeLong(entry.until ?: -1L)
                }
                output.flush()
                file.fd.sync()
            }
            if (active())
                Files.move(
                    temporary,
                    file(id).toPath(),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING,
                )
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    @Synchronized
    fun forget(id: String) {
        file(id).delete()
    }
}
