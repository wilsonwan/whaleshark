package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val VERSION = 2
private const val WITHOUT_STARTERS = 1
private const val MAX_LIST_BYTES = 2 * 1024 * 1024
private const val MAX_WORDS = 200
private val WRITE_EVERY = 2.minutes

/**
 * Only what a row of the list shows. What a session asks is left out, and keys are masked. Those
 * that belong to something else are left out, as nothing here tells that they do. The cursor is
 * null, because nothing can be read or answered from it.
 */
internal fun DirectorySnapshot.forTheList() =
    DirectorySnapshot(
        null,
        entities.values
            .filter { ownerOf(it.id) == null }
            .mapNotNull { it.data.forTheList()?.let { data -> it.copy(data = data) } }
            .associateBy { it.key },
    )

private fun String.words() = hideKeys(this).prefixPoints(MAX_WORDS)

private fun EntityData.forTheList() =
    when (this) {
        is EntityData.Project -> EntityData.Project(name.words(), "", null)
        is EntityData.Session ->
            if (archivedAt != null) null
            else
                EntityData.Session(
                    project,
                    agent,
                    title.words(),
                    state,
                    created,
                    lastActivity,
                    request?.let { SessionRequest("", it.kind, it.at, 0) },
                    mode = null,
                    queue = null,
                    unread = unread,
                    pinnedAt = pinnedAt,
                    snoozedUntil = snoozedUntil,
                    line =
                        line
                            ?.takeIf { it.kind != SessionLineKind.REQUEST }
                            ?.let { it.copy(text = it.text.words()) },
                    startedBy = startedBy?.takeIf { AwaySession.ofStarter(it) != null },
                )
        else -> null
    }

/** The last list of each connection, one file for each, so that the app can start with it. */
internal class KeptLists(folder: () -> File) {
    private val folder by lazy { folder().resolve("lists") }

    private fun file(machine: String) =
        folder.resolve(UUID.nameUUIDFromBytes(machine.toByteArray()).toString())

    /** Null when there is none. A file that cannot be read is removed. */
    @Synchronized
    fun read(machine: String): DirectorySnapshot? {
        val file = file(machine)
        if (!file.isFile) return null
        return try {
            require(file.length() <= MAX_LIST_BYTES)
            DataInputStream(file.readBytes().inputStream()).use {
                val version = it.readInt()
                require(version in WITHOUT_STARTERS..VERSION)
                it.snapshot(starters = version > WITHOUT_STARTERS)
            }
        } catch (_: Exception) {
            file.delete()
            null
        }
    }

    /** Writes nothing when [wanted] says no once it is this list's turn. */
    @Synchronized
    fun write(machine: String, list: DirectorySnapshot, wanted: () -> Boolean = { true }) {
        if (!wanted()) return
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("No folder for the lists.")
        val temporary = Files.createTempFile(folder.toPath(), "list", ".tmp")
        try {
            DataOutputStream(Files.newOutputStream(temporary).buffered()).use {
                it.writeInt(VERSION)
                it.write(list)
            }
            if (Files.size(temporary) > MAX_LIST_BYTES) return drop(machine)
            Files.move(
                temporary,
                file(machine).toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    @Synchronized
    fun drop(machine: String) {
        file(machine).delete()
    }

    @Synchronized
    fun keepOnly(machines: Collection<String>) {
        val kept = machines.map { file(it).name }
        for (file in folder.listFiles().orEmpty()) if (file.name !in kept) file.delete()
    }
}

/** The last list of one connection, until its server sent one since the app started. */
internal class KeptList(
    private val machine: String,
    private val lists: KeptLists,
    first: DirectorySnapshot?,
) {
    private val shown = MutableStateFlow(first)
    val snapshot = shown.asStateFlow()

    /** This list in place of [directory] while the server sent none. */
    fun until(directory: DirectorySnapshot) =
        directory.takeIf { it.cursor != null } ?: shown.value ?: directory

    fun follow(scope: CoroutineScope, directory: DirectoryStore) {
        scope.launch {
            var written = shown.value
            directory.snapshot
                .filter { it.cursor != null }
                .conflate()
                .collect { next ->
                    shown.value = null
                    withContext(Dispatchers.IO) {
                        val list = next.forTheList()
                        if (list == written) return@withContext
                        try {
                            lists.write(machine, list) { scope.isActive }
                            written = list
                        } catch (_: IOException) {}
                    }
                    delay(WRITE_EVERY)
                }
        }
    }
}

private fun DataOutputStream.write(list: DirectorySnapshot) {
    fun <T> optional(value: T?, write: (T) -> Unit) {
        writeBoolean(value != null)
        if (value != null) write(value)
    }
    writeInt(list.entities.size)
    for (entity in list.entities.values) {
        writeUTF(entity.id)
        writeLong(entity.seq)
        val session = entity.data as? EntityData.Session
        writeBoolean(session != null)
        if (session == null) {
            writeUTF((entity.data as EntityData.Project).name)
            continue
        }
        writeUTF(session.project)
        writeUTF(session.agent)
        writeUTF(session.title)
        writeUTF(session.state.wire)
        writeLong(session.created)
        writeLong(session.lastActivity)
        optional(session.request) {
            writeUTF(it.kind)
            writeLong(it.at)
        }
        writeBoolean(session.unread)
        optional(session.pinnedAt, ::writeLong)
        optional(session.snoozedUntil, ::writeLong)
        optional(session.line) {
            writeUTF(it.kind.wire)
            writeUTF(it.text)
        }
        optional(session.startedBy, ::writeUTF)
    }
}

private fun DataInputStream.snapshot(starters: Boolean): DirectorySnapshot {
    fun <T> optional(read: () -> T) = if (readBoolean()) read() else null
    val count = readInt()
    require(count in 0..MAX_ENTITIES)
    val entities =
        List(count) {
            val id = readUTF()
            val seq = readLong()
            val data =
                if (!readBoolean()) EntityData.Project(readUTF(), "", null)
                else
                    EntityData.Session(
                        project = readUTF(),
                        agent = readUTF(),
                        title = readUTF(),
                        state =
                            readUTF().let { wire ->
                                SessionState.entries.first { it.wire == wire }
                            },
                        created = readLong(),
                        lastActivity = readLong(),
                        request = optional { SessionRequest("", readUTF(), readLong(), 0) },
                        mode = null,
                        queue = null,
                        unread = readBoolean(),
                        pinnedAt = optional(::readLong),
                        snoozedUntil = optional(::readLong),
                        line =
                            optional {
                                val wire = readUTF()
                                SessionLine(
                                    SessionLineKind.entries.first { it.wire == wire },
                                    readUTF(),
                                )
                            },
                        startedBy = if (starters) optional(::readUTF) else null,
                    )
            Entity(id, seq, data)
        }
    require(read() == -1)
    return DirectorySnapshot(null, entities.associateBy { it.key })
}
