package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.Delivery
import io.github.wilsonwan.whaleshark.protocol.QueueEntry
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal enum class UnsentState {
    WAITING,
    /** It was handed to the server, and may have arrived. */
    TRIED,
    /** A server without keys does not show it, so only the person can tell what to do. */
    UNSURE,
    /** The server has it, and it is only shown until the server shows it. */
    TAKEN,
}

/** A message that the server is not known to have. [key] becomes its id there. */
internal data class UnsentMessage(
    val key: String,
    val at: Long,
    val content: SavedText,
    val delivery: Delivery? = null,
    val state: UnsentState = UnsentState.WAITING,
    val project: String? = null,
    /** Whether the person wrote it to a session they saw as archived. */
    val archived: Boolean = false,
    /** Whether a key in the text was masked. */
    val hidden: Boolean = false,
    /** The sent message whose place it takes, or null. */
    val replaces: String? = null,
) {
    val text
        get() = content.excerpts.with(content.text)

    /** Whether the server has it as this. A server without keys gives it an id itself. */
    fun isAs(id: String, text: String, at: Long) =
        id == key || text == this.text && at >= this.at - CLOCK_GAP

    fun asEntry() = QueueEntry(key, "follow-up", text, at, content.files.map { it.attachment })
}

/** The messages that wait on this phone, oldest first. [files] keeps them when the app closes. */
internal class Outbox(
    private val files: OutboxFiles? = null,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private var entries by mutableStateOf<Map<DraftKey, List<UnsentMessage>>>(emptyMap())
    private var arriving by mutableStateOf<Map<DraftKey, List<UnsentMessage>>>(emptyMap())
    private var written = emptyMap<DraftKey, List<UnsentMessage>>()
    private var loaded = false
    private val saving = Mutex()

    operator fun get(key: DraftKey) = entries[key].orEmpty()

    /** What the server took just now, and may not show yet. */
    fun arriving(key: DraftKey) = arriving[key].orEmpty()

    fun has(key: DraftKey, message: String?) = this[key].any { it.key == message }

    fun places(machine: String) = entries.keys.filter { it.machine == machine }

    fun change(key: DraftKey, change: (List<UnsentMessage>) -> List<UnsentMessage>) {
        val next = change(this[key])
        entries = if (next.isEmpty()) entries - key else entries + (key to next)
    }

    fun arrives(key: DraftKey, message: UnsentMessage) {
        arriving += key to arriving(key) + message
    }

    fun arrived(key: DraftKey, message: UnsentMessage) {
        val rest = arriving(key) - message
        arriving = if (rest.isEmpty()) arriving - key else arriving + (key to rest)
    }

    fun removeMachine(id: String) {
        entries = entries.filterKeys { it.machine != id }
        arriving = arriving.filterKeys { it.machine != id }
    }

    /** Puts the messages that the phone kept before those written since the app opened. */
    suspend fun load() = saving.withLock { read() }

    private suspend fun read() {
        if (loaded || files == null) return
        written = withContext(io) { files.read() }
        loaded = true
        for ((key, kept) in written) change(key) { new -> (kept + new).distinctBy { it.key } }
    }

    /** Returns once the phone has what the outbox has now. */
    suspend fun save() {
        if (files == null) return
        saving.withLock {
            read()
            val next = entries
            val done =
                withContext(io) {
                    (written.keys + next.keys).filter { key ->
                        try {
                            if (written[key] != next[key]) files.write(key, next[key].orEmpty())
                            true
                        } catch (_: IOException) {
                            false
                        }
                    }
                }
            written = written - done.toSet() + next.filterKeys { it in done }
        }
    }
}

/** One file for each session with messages that wait. */
internal class OutboxFiles(folder: () -> File) {
    private val folder by lazy { folder().resolve("outbox") }

    /** A file that cannot be read is removed. */
    fun read(): Map<DraftKey, List<UnsentMessage>> =
        folder
            .listFiles()
            .orEmpty()
            .mapNotNull { file ->
                try {
                    decode(Json.parseToJsonElement(file.readText()).jsonObject)
                } catch (_: IllegalArgumentException) {
                    null
                } catch (_: NoSuchElementException) {
                    null
                } ?: null.also { file.delete() }
            }
            .toMap()

    /** Saves [messages] with every key in them masked. */
    fun write(key: DraftKey, messages: List<UnsentMessage>) {
        val file = folder.resolve(draftFileName(key))
        if (messages.isEmpty()) {
            file.delete()
            return
        }
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("No folder for the outbox.")
        file.writeAtOnce(encode(key, messages).toString())
    }

    private fun encode(key: DraftKey, messages: List<UnsentMessage>) = buildJsonObject {
        put("machine", key.machine)
        put("session", key.session)
        putJsonArray("messages") {
            for (message in messages) addJsonObject {
                val masked = message.content.masked()
                put("key", message.key)
                put("at", message.at)
                put("content", masked.encode())
                put("delivery", message.delivery?.name)
                put("state", message.state.name)
                put("project", message.project)
                put("archived", message.archived)
                put("hidden", message.hidden || masked != message.content)
                put("replaces", message.replaces)
            }
        }
    }

    private fun decode(row: JsonObject) =
        DraftKey(row.needed("machine"), row.needed("session")) to
            row.getValue("messages").jsonArray.map {
                val message = it.jsonObject
                UnsentMessage(
                    message.needed("key"),
                    message.needed("at").toLong(),
                    savedText(message.getValue("content").jsonObject),
                    message.text("delivery")?.let(Delivery::valueOf),
                    UnsentState.valueOf(message.needed("state")),
                    message.text("project"),
                    message.needed("archived").toBooleanStrict(),
                    message.needed("hidden").toBooleanStrict(),
                    message.text("replaces"),
                )
            }
}

/** How far the clocks of the phone and the computer may be apart. */
private const val CLOCK_GAP = 5000L
