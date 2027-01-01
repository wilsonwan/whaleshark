package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState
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
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

private const val WITHOUT_STARTERS = 1
private const val WITH_MISSIONS = 3
private const val WITH_FOLDER_PATHS = 4
private const val WITH_FOLDER_MARKS = 5
private const val WITH_COMPARISONS = 6
private const val WITH_ACCESS = 7
private const val PROJECT = 0
private const val SESSION = 1
private const val MISSION = 2
private const val MARKED_PROJECT = 3
private const val MAX_LIST_BYTES = 2 * 1024 * 1024
private const val MAX_WORDS = 200
private val WRITE_EVERY = 2.minutes

/**
 * Only what a row of the lists shows. What a session asks is left out, and keys are masked. Those
 * that belong to something else are left out, except the coordinators, which come with their
 * missions. A mission counts as changed when one of its sessions was active, as those are gone. The
 * cursor is null, because nothing can be read or answered from it.
 */
internal fun DirectorySnapshot.forTheList(): DirectorySnapshot {
    val facts = missionFacts()
    val names =
        entities.values
            .mapNotNull { (it.data as? EntityData.Project)?.name?.words()?.oneLine() }
            .groupingBy { it }
            .eachCount()
    val kept =
        entities.values.mapNotNull { entity ->
            val folder = entity.data as? EntityData.Project
            if (folder != null) {
                val name = folder.name.words()
                val path = if (names.getValue(name.oneLine()) > 1) hideKeys(folder.path) else ""
                return@mapNotNull entity.copy(
                    data =
                        EntityData.Project(
                            name,
                            path,
                            null,
                            icon = folder.folderMark?.let { LETTER_ICON },
                            folderMark = folder.folderMark,
                        )
                )
            }
            val of = (entity.data as? EntityData.Session)?.let { ownerOf(entity.id) }
            val led = (of as? MissionOf)?.takeIf { it.part == null && it.session == entity.id }
            if (of != null && led == null) return@mapNotNull null
            entity.data.forTheList(led?.mission, facts[entity.id]?.active ?: 0)?.let {
                entity.copy(data = it)
            }
        }
    return DirectorySnapshot(null, kept.associateBy { it.key })
}

private fun String.words() = hideKeys(this).prefixPoints(MAX_WORDS)

/**
 * A session coordinates the mission [led], if any. The sessions of a mission were last [active].
 */
private fun EntityData.forTheList(led: String?, active: Long) =
    when (this) {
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
                    mission = led?.let { SessionMission(it) },
                    comparison =
                        comparison?.let {
                            it.copy(agent = it.agent.words(), model = it.model.words())
                        },
                )
        is EntityData.Mission ->
            EntityData.Mission(
                title.words(),
                icon.prefixPoints(MAX_WORDS),
                reached,
                session,
                done = 0,
                total = 0,
                needsYou,
                newDecisions = 0,
                createdAt,
                maxOf(updatedAt, active),
                archivedAt,
                notify,
                color,
            )
        else -> null
    }

/** The last list of each connection, one file for each, so that the app can start with it. */
internal class KeptLists(folder: () -> File) {
    private val folder by lazy { folder().resolve("lists") }

    fun file(machine: String) =
        folder.resolve(UUID.nameUUIDFromBytes(machine.toByteArray()).toString())

    /** Null when there is none. A file that cannot be read is removed. */
    fun read(machine: String) = readSaved(machine)?.snapshot

    @Synchronized
    fun readSaved(machine: String): SavedList? {
        val file = file(machine)
        if (!file.isFile) return null
        return try {
            require(file.length() <= MAX_LIST_BYTES)
            DataInputStream(file.readBytes().inputStream()).use {
                val version = it.readInt()
                require(version in WITHOUT_STARTERS..WITH_ACCESS)
                it.snapshot(version)
            }
        } catch (_: Exception) {
            file.delete()
            null
        }
    }

    /** Writes nothing when [wanted] says no once it is this list's turn. */
    @Synchronized
    fun write(
        machine: String,
        list: DirectorySnapshot,
        access: ListAccess? = null,
        wanted: () -> Boolean = { true },
    ) {
        if (!wanted()) return
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("No folder for the lists.")
        val temporary = Files.createTempFile(folder.toPath(), "list", ".tmp")
        try {
            DataOutputStream(Files.newOutputStream(temporary).buffered()).use {
                it.write(list, access)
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
    val access: ListAccess? = null,
) {
    private val shown = MutableStateFlow(first)
    val snapshot = shown.asStateFlow()

    fun forget() {
        shown.value = null
        lists.drop(machine)
    }

    fun keepConfirmed(directory: DirectorySnapshot, permission: ListAccess, wanted: () -> Boolean) {
        if (directory.cursor != null)
            lists.write(machine, directory.forTheList(), permission, wanted)
    }

    /** This list in place of [directory] while the server sent none. */
    fun until(directory: DirectorySnapshot) =
        directory.takeIf { it.cursor != null } ?: shown.value ?: directory

    fun follow(scope: CoroutineScope, directory: DirectoryStore, state: StateFlow<MachineState>) {
        scope.launch {
            var written = shown.value?.let { SavedList(it, access) }
            combine(directory.snapshot, state, directory.activity) { snapshot, link, activity ->
                    snapshot to (link as? MachineState.Connected)?.takeIf { activity.current }
                }
                .filter { it.first.cursor != null && it.second != null }
                .conflate()
                .collect { (next, link) ->
                    shown.value = null
                    withContext(Dispatchers.IO) {
                        val list =
                            SavedList(
                                next.forTheList(),
                                next.listAccess(checkNotNull(link).features),
                            )
                        if (list == written) return@withContext
                        try {
                            lists.write(machine, list.snapshot, list.access) {
                                scope.isActive && directory.snapshot.value === next
                            }
                            written = list
                        } catch (_: IOException) {}
                    }
                    delay(WRITE_EVERY)
                }
        }
    }
}

private fun DataOutputStream.write(list: DirectorySnapshot, access: ListAccess?) {
    fun <T> optional(value: T?, write: (T) -> Unit) {
        writeBoolean(value != null)
        if (value != null) write(value)
    }
    val folders = list.entities.values.asSequence().mapNotNull { it.data as? EntityData.Project }
    val version =
        when {
            access != null -> WITH_ACCESS
            list.entities.values.any { (it.data as? EntityData.Session)?.comparison != null } ->
                WITH_COMPARISONS
            folders.any { it.folderMark != null } -> WITH_FOLDER_MARKS
            folders.any { it.path.isNotEmpty() } -> WITH_FOLDER_PATHS
            else -> WITH_MISSIONS
        }
    writeInt(version)
    if (access != null) {
        writeUTF(access.server)
        writeUTF(access.epoch)
        writeBoolean(access.manual)
    }
    writeInt(list.entities.size)
    for (entity in list.entities.values) {
        writeUTF(entity.id)
        writeLong(entity.seq)
        val session =
            when (val data = entity.data) {
                is EntityData.Session -> data
                is EntityData.Mission -> {
                    writeByte(MISSION)
                    writeUTF(data.title)
                    writeUTF(data.icon)
                    writeBoolean(data.reached)
                    optional(data.session, ::writeUTF)
                    writeLong(data.needsYou)
                    writeLong(data.createdAt)
                    writeLong(data.updatedAt)
                    optional(data.archivedAt, ::writeLong)
                    optional(data.notify, ::writeUTF)
                    optional(data.color) { writeUTF(it.wire) }
                    continue
                }
                else -> {
                    val folder = data as EntityData.Project
                    val mark = folder.folderMark
                    writeByte(if (mark == null) PROJECT else MARKED_PROJECT)
                    writeUTF(folder.name)
                    if (version >= WITH_FOLDER_PATHS) writeUTF(folder.path)
                    if (mark != null) writeUTF(mark.json().toString())
                    continue
                }
            }
        writeByte(SESSION)
        if (access != null) {
            writeBoolean(entity.id in access.blocked)
            writeBoolean(entity.id in access.onlineArchive)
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
        optional(session.mission) { writeUTF(it.id) }
        if (version >= WITH_COMPARISONS)
            optional(session.comparison) {
                writeUTF(it.id)
                writeUTF(it.agent)
                writeUTF(it.model)
            }
    }
}

private fun DataInputStream.mission() =
    EntityData.Mission(
        title = readUTF(),
        icon = readUTF(),
        reached = readBoolean(),
        session = optional(::readUTF),
        done = 0,
        total = 0,
        needsYou = readLong(),
        newDecisions = 0,
        createdAt = readLong(),
        updatedAt = readLong(),
        archivedAt = optional(::readLong),
        notify = optional(::readUTF),
        color =
            optional { readUTF().let { wire -> MissionColor.entries.first { it.wire == wire } } },
    )

private fun <T> DataInputStream.optional(read: () -> T) = if (readBoolean()) read() else null

private fun DataInputStream.snapshot(version: Int): SavedList {
    val blocked = mutableSetOf<String>()
    val onlineArchive = mutableSetOf<String>()
    val access =
        if (version >= WITH_ACCESS)
            ListAccess(readUTF(), readUTF(), readBoolean(), blocked, onlineArchive).also {
                require(
                    it.server.isNotEmpty() && it.epoch.length in 1..ProtocolLimits.MAX_EPOCH_LENGTH
                )
            }
        else null
    val count = readInt()
    require(count in 0..MAX_ENTITIES)
    val lastKind =
        when {
            version < WITH_MISSIONS -> SESSION
            version <= WITH_FOLDER_PATHS -> MISSION
            else -> MARKED_PROJECT
        }
    val entities =
        List(count) {
            val id = readUTF()
            val seq = readLong()
            require(seq in 0..MAX_SAFE_INTEGER)
            val kind = readByte().toInt()
            require(kind in PROJECT..lastKind)
            if (access != null && kind == SESSION) {
                if (readBoolean()) blocked.add(id)
                if (readBoolean()) onlineArchive.add(id)
            }
            val data =
                if (kind == PROJECT || kind == MARKED_PROJECT) {
                    val name = readUTF()
                    val path = if (version >= WITH_FOLDER_PATHS) readUTF() else ""
                    if (kind == PROJECT) EntityData.Project(name, path, null)
                    else
                        EntityData.Project(
                            name,
                            path,
                            null,
                            icon = LETTER_ICON,
                            folderMark = readFolderMark(Json.parseToJsonElement(readUTF())),
                        )
                } else if (kind == MISSION) mission()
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
                        startedBy = if (version > WITHOUT_STARTERS) optional(::readUTF) else null,
                        mission =
                            if (version < WITH_MISSIONS) null
                            else optional { SessionMission(readUTF()) },
                        comparison =
                            if (version < WITH_COMPARISONS) null
                            else optional { ModelComparison(readUTF(), readUTF(), readUTF()) },
                    )
            Entity(id, seq, data)
        }
    require(read() == -1)
    val missions =
        entities.mapNotNullTo(HashSet()) { entity ->
            entity.id.takeIf { entity.data is EntityData.Mission }
        }
    val listed = entities.filter { entity ->
        val of = (entity.data as? EntityData.Session)?.mission
        of == null || of.id in missions
    }
    return SavedList(DirectorySnapshot(null, listed.associateBy { it.key }), access)
}
