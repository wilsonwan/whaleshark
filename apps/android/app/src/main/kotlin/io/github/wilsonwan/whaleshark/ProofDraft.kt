package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ProofPicture
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal class ProofDraft(
    val notes: List<WaitingNote> = emptyList(),
    val editing: WaitingNote? = null,
    val key: String? = null,
)

internal class ProofDraftFile(private val file: File, private val storage: CoroutineDispatcher) {
    suspend fun read() =
        withContext(storage) {
            if (!file.exists()) return@withContext ProofDraft()
            val row = Json.parseToJsonElement(file.readText()).jsonObject
            ProofDraft(
                row.getValue("notes").jsonArray.map { decode(it.jsonObject) },
                row["editing"]?.let { decode(it.jsonObject) },
                row.text("key"),
            )
        }

    suspend fun write(draft: ProofDraft) =
        withContext(storage) {
            if (draft.notes.isEmpty() && draft.editing == null && draft.key == null) {
                Files.deleteIfExists(file.toPath())
                return@withContext
            }
            val folder = checkNotNull(file.parentFile)
            if (!folder.isDirectory && !folder.mkdirs()) throw IOException("Cannot save notes.")
            val notes = draft.notes.map { encode(it) }
            val editing = draft.editing?.let { encode(it) }
            file.writeAtOnce(
                buildJsonObject {
                    put("notes", JsonArray(notes))
                    editing?.let { put("editing", it) }
                    draft.key?.let { put("key", it) }
                }
                    .toString()
            )
        }

    private suspend fun encode(waiting: WaitingNote): JsonObject {
        val still = waiting.mark.still?.await()
        val note = waiting.note
        return buildJsonObject {
            put("id", waiting.id)
            put("x", note.x)
            put("y", note.y)
            put("text", hideKeys(note.text))
            note.at?.let { put("at", it) }
            note.picture?.let { put("picture", it.name) }
            note.element?.let { put("element", hideKeys(it)) }
            still?.let { put("still", Base64.getEncoder().encodeToString(it)) }
        }
    }

    private fun decode(row: JsonObject): WaitingNote {
        val note =
            ProofNote(
                row.needed("x").toDouble(),
                row.needed("y").toDouble(),
                row.needed("text"),
                row.text("at")?.toLong(),
                row.text("picture")?.let(ProofPicture::valueOf),
                row.text("element"),
            )
        val still = row.text("still")?.let { CompletableDeferred(Base64.getDecoder().decode(it)) }
        return WaitingNote(row.needed("id").toInt(), Marked(note, still))
    }
}
