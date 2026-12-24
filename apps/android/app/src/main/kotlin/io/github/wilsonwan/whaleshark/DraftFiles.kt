package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.StartedFrom
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlinx.serialization.json.*

/**
 * The project of a draft's session, or the one a new session starts in, and the item it is from.
 */
internal data class Origin(val project: String, val from: StartedFrom? = null)

/** [since] is when the server had the file, in milliseconds since the epoch. */
internal data class SavedFile(val attachment: Attachment, val since: Long)

internal data class SavedDraft(
    val key: DraftKey,
    val text: String,
    val origin: Origin? = null,
    val files: List<SavedFile> = emptyList(),
    /** Whether a key in the text was masked. */
    val hidden: Boolean = false,
    /** The queued message that this one replaces, or null. */
    val edits: String? = null,
    val excerpts: List<Excerpt> = emptyList(),
)

/** The unsent messages on this phone, one file for each. */
internal class DraftFiles(folder: () -> File) {
    private val folder by lazy { folder().resolve("drafts") }

    private fun file(key: DraftKey) =
        folder.resolve(
            "${UUID.nameUUIDFromBytes("${key.machine}\n${key.session ?: ""}".toByteArray())}.json"
        )

    /** The drafts, the one saved longest ago first. A file that cannot be read is removed. */
    fun read(): List<SavedDraft> =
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
            .sortedBy { it.first }
            .map { it.second }

    /** Saves [draft] with every key in it masked. */
    fun write(draft: SavedDraft) {
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("No folder for the drafts.")
        val text = hideKeys(draft.text)
        val excerpts = draft.excerpts.map { it.copy(text = hideKeys(it.text)) }
        val hidden = text != draft.text || excerpts != draft.excerpts
        val saved = draft.copy(text = text, hidden = hidden, excerpts = excerpts)
        val temporary = Files.createTempFile(folder.toPath(), "draft", ".tmp")
        try {
            Files.write(temporary, encode(saved).toString().toByteArray())
            Files.move(
                temporary,
                file(draft.key).toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    fun delete(key: DraftKey) {
        file(key).delete()
    }

    private fun encode(draft: SavedDraft) = buildJsonObject {
        put("at", System.currentTimeMillis())
        put("machine", draft.key.machine)
        put("session", draft.key.session)
        put("text", draft.text)
        put("hidden", draft.hidden)
        put("edits", draft.edits)
        draft.origin?.let { origin ->
            put("project", origin.project)
            origin.from?.let {
                put("pull", it.pull)
                put("number", it.number)
            }
        }
        putJsonArray("excerpts") {
            for (excerpt in draft.excerpts) addJsonObject {
                put("kind", excerpt.kind.name)
                put("source", excerpt.source)
                put("text", excerpt.text)
            }
        }
        putJsonArray("files") {
            for ((attachment, since) in draft.files) addJsonObject {
                put("id", attachment.id)
                put("kind", attachment.kind.name)
                put("name", attachment.name)
                put("size", attachment.size)
                put("mediaType", attachment.mediaType)
                put("durationMs", attachment.durationMs)
                put("since", since)
            }
        }
    }

    private fun decode(row: JsonObject): Pair<Long, SavedDraft> {
        fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.contentOrNull
        fun JsonObject.needed(name: String) = requireNotNull(text(name))
        val from =
            row["number"]?.let { number ->
                StartedFrom(row.needed("pull").toBooleanStrict(), number.jsonPrimitive.int)
            }
        val draft =
            SavedDraft(
                DraftKey(row.needed("machine"), row.text("session")),
                row.needed("text"),
                row["project"]?.let { Origin(it.jsonPrimitive.content, from) },
                row.getValue("files").jsonArray.map {
                    val file = it.jsonObject
                    val attachment =
                        Attachment(
                            file.needed("id"),
                            AttachmentKind.valueOf(file.needed("kind")),
                            file.needed("name"),
                            file.needed("size").toLong(),
                            file.text("mediaType"),
                            file.text("durationMs")?.toLong(),
                        )
                    SavedFile(attachment, file.needed("since").toLong())
                },
                row.needed("hidden").toBooleanStrict(),
                row["edits"]?.jsonPrimitive?.contentOrNull,
                row["excerpts"]?.jsonArray.orEmpty().map {
                    val excerpt = it.jsonObject
                    Excerpt(
                        ExcerptKind.entries.find { it.name == excerpt.needed("kind") }
                            ?: ExcerptKind.QUOTE,
                        excerpt.needed("source"),
                        excerpt.needed("text"),
                    )
                },
            )
        return row.needed("at").toLong() to draft
    }
}
