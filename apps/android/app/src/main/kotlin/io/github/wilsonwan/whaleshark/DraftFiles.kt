package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.PullSource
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
internal data class Origin(
    val project: String,
    val from: StartedFrom? = null,
    val namedComputer: Boolean = false,
)

/**
 * [since] is when the server had the file, in milliseconds since the epoch. The file of a message
 * that was sent before goes [again], and stays on the server.
 */
internal data class SavedFile(
    val attachment: Attachment,
    val since: Long,
    val again: Boolean = false,
    val pasted: String? = null,
    val local: String? = null,
    val pageNote: String? = null,
) {
    val onPhone
        get() = local != null && since < 0

    fun pending() =
        copy(attachment = attachment.copy(id = "phone-" + local?.takeLast(36)), since = -1)
}

internal data class InterruptedFile(val name: String, val kind: AttachmentKind, val size: Long)

internal data class ReturnedWords(
    val length: Int,
    val files: List<String>,
    val previous: String?,
    val item: String?,
)

internal data class SavedText(
    val text: String,
    val files: List<SavedFile>,
    val excerpts: List<Excerpt> = emptyList(),
    val pending: List<String> = emptyList(),
    val interrupted: List<InterruptedFile> = emptyList(),
    val uncertainRemoval: Boolean = false,
    val returned: ReturnedWords? = null,
    val command: String? = null,
) {
    fun draft(queued: Boolean = false): Draft {
        val chips =
            files.map {
                if (queued && it.local == null)
                    UploadChip(it.copy(since = System.currentTimeMillis()))
                else UploadChip(it)
            } + pending.map(::UploadChip) + interrupted.map(::UploadChip)
        val added =
            returned
                ?.takeIf { it.length in 0..text.length }
                ?.let { words ->
                    val suffix = text.takeLast(words.length)
                    if (suffix.isNotEmpty() && suffix != text && !text.endsWith("\n\n$suffix")) null
                    else
                        ReturnedMessage(
                            suffix,
                            chips.filter { it.ready?.id in words.files },
                            words.previous,
                            words.item,
                        )
                }
        return Draft(
            text,
            chips = chips,
            excerpts = excerpts,
            returned = added,
            command = command,
            uncertainRemoval = uncertainRemoval,
        )
    }

    /** With every key in it masked, as nothing else is written to the phone. */
    fun masked() =
        copy(
            text = hideKeys(text),
            pending = pending.map(::hideKeys),
            files =
                files.map {
                    it.copy(
                        pasted = it.pasted?.let(::hideKeys),
                        pageNote = it.pageNote?.let(::hideKeys),
                    )
                },
            excerpts =
                excerpts.map {
                    it.copy(text = hideKeys(it.text), comment = it.comment?.let(::hideKeys))
                },
        )
}

internal data class KeptMessage(val at: Long, val body: SavedText, val hidden: Boolean = false)

internal data class SavedQuestion(val key: String, val length: Int, val count: Int)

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
    val pending: List<String> = emptyList(),
    val interrupted: List<InterruptedFile> = emptyList(),
    /** What stood in the box before the edit, or null. */
    val aside: SavedText? = null,
    /** The sent message that this one replaces, or null. */
    val replaces: String? = null,
    val kept: List<KeptMessage> = emptyList(),
    val revision: Long? = null,
    val unchangedEdit: Boolean = false,
    val uncertainRemoval: Boolean = false,
    val returned: ReturnedWords? = null,
    val handledAnswers: List<AnswerKey> = emptyList(),
    val movedFrom: String? = null,
    val returnedMessage: String? = null,
    val question: SavedQuestion? = null,
    val command: String? = null,
) {
    /** Whether the box has nothing. */
    val empty
        get() =
            text.isEmpty() &&
                files.isEmpty() &&
                excerpts.isEmpty() &&
                pending.isEmpty() &&
                interrupted.isEmpty()
}

internal fun draftFileName(key: DraftKey) =
    "${UUID.nameUUIDFromBytes("${key.machine}\n${key.session ?: ""}".toByteArray())}.json"

internal fun File.draftFiles() =
    listFiles().orEmpty().filter { file ->
        if (file.extension == "tmp") file.delete()
        file.isFile && file.extension == "json"
    }

/** The unsent messages on this phone, one file for each. */
internal class DraftFiles(folder: () -> File) {
    private val folder by lazy { folder().resolve("drafts") }

    val copies by lazy { PhoneCopies(this.folder.resolve("attachments")) }

    fun proofs(machine: String) =
        folder.resolve("proofs").resolve(draftFileName(DraftKey(machine, null)))

    private fun file(key: DraftKey) = folder.resolve(draftFileName(key))

    private val exchange
        get() = folder.resolve("exchange")

    /** Once staged, [read] sees all replacements even if [finishExchange] is interrupted. */
    fun stageStarts(drafts: Collection<SavedDraft>) {
        finishExchange()
        if (drafts.size < 2) {
            drafts.singleOrNull()?.let(::write)
            return
        }
        val staging = folder.resolve("staging")
        if (staging.exists() && !staging.deleteRecursively())
            throw IOException("Cannot stage drafts.")
        if (!staging.mkdirs()) throw IOException("Cannot stage drafts.")
        for (draft in drafts) staging.resolve(draftFileName(draft.key)).writeAtOnce(encoded(draft))
        Files.move(staging.toPath(), exchange.toPath(), StandardCopyOption.ATOMIC_MOVE)
    }

    fun finishExchange() {
        if (!exchange.exists()) return
        for (file in exchange.draftFiles()) {
            Files.move(
                file.toPath(),
                folder.resolve(file.name).toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        }
        Files.delete(exchange.toPath())
    }

    /** The drafts, the one saved longest ago first. A file that cannot be read is removed. */
    fun read(): List<SavedDraft> =
        (exchange.draftFiles() + folder.draftFiles())
            .distinctBy { it.name }
            .mapNotNull { file ->
                try {
                    decode(Json.parseToJsonElement(file.readText()).jsonObject).takeIf {
                        file.name == draftFileName(it.second.key)
                    }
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
        if (draft.key.session == null) finishExchange()
        file(draft.key).writeAtOnce(encoded(draft))
    }

    private fun encoded(draft: SavedDraft): String {
        val original = SavedText(draft.text, draft.files, draft.excerpts, draft.pending)
        val masked = original.masked()
        val aside = draft.aside?.masked()
        val hidden = draft.hidden || masked != original || aside != draft.aside
        val kept =
            draft.kept.map {
                val masked = it.body.masked()
                it.copy(body = masked, hidden = it.hidden || masked != it.body)
            }
        val saved =
            draft.copy(
                text = masked.text,
                files = masked.files,
                pending = masked.pending,
                hidden = hidden,
                excerpts = masked.excerpts,
                aside = aside,
                kept = kept,
            )
        return encode(saved).toString()
    }

    fun delete(key: DraftKey) {
        if (key.session == null) finishExchange()
        Files.deleteIfExists(file(key).toPath())
    }

    private fun encode(draft: SavedDraft) = buildJsonObject {
        put("at", System.currentTimeMillis())
        put("machine", draft.key.machine)
        put("session", draft.key.session)
        put("text", draft.text)
        draft.text.pickedCommand(draft.command)?.let { put("command", it) }
        draft.question?.let {
            putJsonObject("question") {
                put("key", it.key)
                put("length", it.length)
                put("count", it.count)
            }
        }
        draft.movedFrom?.let { put("movedFrom", it) }
        draft.returnedMessage?.let { put("returnedMessage", it) }
        put("hidden", draft.hidden)
        if (draft.uncertainRemoval) put("uncertainRemoval", true)
        put("edits", draft.edits)
        draft.revision?.let { put("revision", it) }
        put("replaces", draft.replaces)
        if (draft.unchangedEdit) put("unchangedEdit", true)
        draft.origin?.let { origin ->
            put("project", origin.project)
            if (origin.namedComputer) put("namedComputer", true)
            origin.from?.let {
                put("pull", it.pull)
                put("number", it.number)
                it.source?.let { source -> put("source", source.json()) }
            }
        }
        put("excerpts", encodeExcerpts(draft.excerpts))
        put("files", encodeFiles(draft.files))
        if (draft.kept.isNotEmpty())
            putJsonArray("kept") {
                for (message in draft.kept) addJsonObject {
                    put("at", message.at)
                    put("body", message.body.encode())
                    put("hidden", message.hidden)
                }
            }
        if (draft.handledAnswers.isNotEmpty())
            putJsonArray("recovered") {
                for (answer in draft.handledAnswers) addJsonObject { answer.writeTo(this) }
            }
        putReturned(draft.returned)
        putPending(draft.pending, draft.interrupted)
        draft.aside?.let { put("aside", it.encode()) }
    }

    private fun decode(row: JsonObject): Pair<Long, SavedDraft> {
        val from =
            row["number"]?.let { number ->
                val source =
                    row["source"]?.jsonObject?.let {
                        PullSource(
                            it.needed("owner"),
                            it.needed("name"),
                            it.needed("remote"),
                            it.needed("branch"),
                            it.needed("base"),
                        )
                    }
                StartedFrom(row.needed("pull").toBooleanStrict(), number.jsonPrimitive.int, source)
            }
        val draft =
            SavedDraft(
                DraftKey(row.needed("machine"), row.text("session")),
                row.needed("text"),
                row["project"]?.let {
                    Origin(
                        it.jsonPrimitive.content,
                        from,
                        namedComputer = row["namedComputer"]?.jsonPrimitive?.booleanOrNull == true,
                    )
                },
                files(row),
                row.needed("hidden").toBooleanStrict(),
                row["edits"]?.jsonPrimitive?.contentOrNull,
                excerpts(row),
                pending(row),
                interrupted(row),
                row["aside"]?.jsonObject?.let(::savedText),
                row["replaces"]?.jsonPrimitive?.contentOrNull,
                row["kept"]?.jsonArray.orEmpty().map {
                    val message = it.jsonObject
                    KeptMessage(
                        message.needed("at").toLong(),
                        savedText(message.getValue("body").jsonObject),
                        message.needed("hidden").toBooleanStrict(),
                    )
                },
                row["revision"]?.jsonPrimitive?.content?.toLong(),
                unchangedEdit = row["unchangedEdit"]?.jsonPrimitive?.booleanOrNull == true,
                uncertainRemoval = row["uncertainRemoval"]?.jsonPrimitive?.booleanOrNull == true,
                returned = returnedWords(row),
                command = row.text("command"),
                movedFrom = row.text("movedFrom"),
                returnedMessage = row.text("returnedMessage"),
                question =
                    row["question"]?.jsonObject?.let {
                        SavedQuestion(
                            it.needed("key"),
                            it.needed("length").toInt(),
                            it.needed("count").toInt(),
                        )
                    },
                handledAnswers =
                    row["recovered"]?.jsonArray.orEmpty().map { AnswerKey(it.jsonObject) },
            )
        return row.needed("at").toLong() to draft
    }
}

private fun encodeExcerpts(excerpts: List<Excerpt>) = buildJsonArray {
    for (excerpt in excerpts) addJsonObject {
        put("kind", excerpt.kind.name)
        put("source", excerpt.source)
        put("text", excerpt.text)
        excerpt.place?.let {
            put("item", it.item)
            put("seq", it.seq)
        }
        excerpt.comment?.let { put("comment", it) }
    }
}

private fun encodeFiles(files: List<SavedFile>) = buildJsonArray {
    for ((attachment, since, again, pasted, local, pageNote) in files) addJsonObject {
        put("id", attachment.id)
        put("kind", attachment.kind.name)
        put("name", attachment.name)
        put("size", attachment.size)
        put("mediaType", attachment.mediaType)
        put("durationMs", attachment.durationMs)
        put("since", since)
        put("again", again)
        pasted?.let { put("pasted", it) }
        local?.let { put("local", it) }
        pageNote?.let { put("pageNote", it) }
    }
}

internal fun JsonObject.text(name: String) = get(name)?.jsonPrimitive?.contentOrNull

internal fun JsonObject.needed(name: String) = requireNotNull(text(name))

private fun files(row: JsonObject) =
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
        SavedFile(
            attachment,
            file.needed("since").toLong(),
            file["again"]?.jsonPrimitive?.booleanOrNull == true,
            file.text("pasted"),
            file.text("local"),
            file.text("pageNote"),
        )
    }

private fun excerpts(row: JsonObject) =
    row["excerpts"]?.jsonArray.orEmpty().map {
        val excerpt = it.jsonObject
        Excerpt(
            ExcerptKind.entries.find { it.name == excerpt.needed("kind") } ?: ExcerptKind.QUOTE,
            excerpt.needed("source"),
            excerpt.needed("text"),
            excerpt["item"]?.jsonPrimitive?.contentOrNull?.let { id ->
                excerpt["seq"]?.jsonPrimitive?.longOrNull?.let { AnswerPlace(id, it) }
            },
            excerpt.text("comment"),
        )
    }

internal fun SavedText.encode() = buildJsonObject {
    put("text", text)
    text.pickedCommand(command)?.let { put("command", it) }
    put("excerpts", encodeExcerpts(excerpts))
    put("files", encodeFiles(files))
    putReturned(returned)
    putPending(pending, interrupted)
    if (uncertainRemoval) put("uncertainRemoval", true)
}

private fun JsonObjectBuilder.putReturned(words: ReturnedWords?) {
    if (words != null)
        putJsonObject("returned") {
            put("length", words.length)
            put("previous", words.previous)
            put("item", words.item)
            put("files", JsonArray(words.files.map(::JsonPrimitive)))
        }
}

private fun returnedWords(row: JsonObject) =
    (row["returned"] as? JsonObject)?.let { words ->
        val length = (words["length"] as? JsonPrimitive)?.intOrNull ?: return@let null
        val files = (words["files"] as? JsonArray) ?: return@let null
        val ids = files.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        ReturnedWords(length, ids, words.text("previous"), words.text("item"))
    }

private fun JsonObjectBuilder.putPending(
    pending: List<String>,
    interrupted: List<InterruptedFile>,
) {
    if (interrupted.isNotEmpty())
        putJsonArray("interrupted") {
            for (file in interrupted) addJsonObject {
                put("name", hideKeys(file.name))
                put("kind", file.kind.name)
                put("size", file.size)
            }
        }
    if (pending.isNotEmpty()) put("pending", JsonArray(pending.map { JsonPrimitive(it) }))
}

private fun interrupted(row: JsonObject) =
    row["interrupted"]?.jsonArray.orEmpty().map {
        val file = it.jsonObject
        InterruptedFile(
            file.needed("name"),
            AttachmentKind.valueOf(file.needed("kind")),
            file.needed("size").toLong(),
        )
    }

private fun pending(row: JsonObject) =
    row["pending"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }

internal fun savedText(row: JsonObject) =
    SavedText(
        row.needed("text"),
        files(row),
        excerpts(row),
        pending(row),
        interrupted(row),
        row["uncertainRemoval"]?.jsonPrimitive?.booleanOrNull == true,
        returnedWords(row),
        row.needed("text").pickedCommand(row.text("command")),
    )

/** Leaves the old file whole when the new one cannot be written. */
internal fun File.writeAtOnce(text: String) {
    val temporary = Files.createTempFile(checkNotNull(parentFile).toPath(), "draft", ".tmp")
    try {
        Files.write(temporary, text.toByteArray())
        Files.move(
            temporary,
            toPath(),
            StandardCopyOption.ATOMIC_MOVE,
            StandardCopyOption.REPLACE_EXISTING,
        )
    } finally {
        Files.deleteIfExists(temporary)
    }
}
