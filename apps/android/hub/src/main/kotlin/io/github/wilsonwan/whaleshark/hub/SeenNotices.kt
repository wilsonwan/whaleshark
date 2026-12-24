package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

private const val PREFIX = "seen."
private const val MAX_COMPUTERS = 64

/** As many as the hub keeps of one computer. */
private const val MAX_SUBJECTS = 100

/** How each is stored. The first two are what older versions of the app wrote. */
private val names =
    mapOf(
        NoticeAbout.SESSION to "false",
        NoticeAbout.AUTOMATION to "true",
        NoticeAbout.GUEST to "guest",
        NoticeAbout.CHANGE to "change",
    )

/** The last notices about each session and automation that this phone had, by any way. */
class SeenNotices internal constructor(private val storage: SettingsStorage) {
    private data class Seen(val last: String, val before: String?)

    private val computers = linkedMapOf<String, LinkedHashMap<NoticeSubject, Seen>>()

    internal fun load(texts: Map<String, String>) {
        for ((key, text) in texts) {
            val computer = key.removePrefix(PREFIX)
            if (computer == key) continue
            val seen = read(text)
            if (seen == null) storage.save(key, null) else computers[computer] = seen
        }
    }

    fun has(computer: String, subject: NoticeSubject, id: String): Boolean {
        val seen = computers[computer]?.get(subject) ?: return false
        return id == seen.last || id == seen.before
    }

    /** Whether any computer told this before. */
    fun hasFromAny(subject: NoticeSubject, id: String) = computers.keys.any { has(it, subject, id) }

    /** Whether a newer notice about the same came after [id]. */
    fun hasNewer(computer: String, subject: NoticeSubject, id: String) =
        computers[computer]?.get(subject)?.before == id

    fun saw(computer: String, subject: NoticeSubject, id: String) {
        if (has(computer, subject, id)) return
        val all = computers.remove(computer) ?: linkedMapOf()
        val last = all.remove(subject)?.last
        all[subject] = Seen(id, last)
        if (all.size > MAX_SUBJECTS) all.remove(all.keys.first())
        computers[computer] = all
        storage.save(PREFIX + computer, text(all))
        if (computers.size > MAX_COMPUTERS) {
            val oldest = computers.keys.first()
            computers.remove(oldest)
            storage.save(PREFIX + oldest, null)
        }
    }

    private fun text(all: Map<NoticeSubject, Seen>) =
        JsonArray(
                all.map { (subject, seen) ->
                    JsonArray(
                        listOf(
                            JsonPrimitive(subject.id),
                            JsonPrimitive(names.getValue(subject.about)),
                            JsonPrimitive(seen.last),
                            JsonPrimitive(seen.before.orEmpty()),
                        )
                    )
                }
            )
            .toString()

    private fun read(text: String): LinkedHashMap<NoticeSubject, Seen>? =
        try {
            Json.parseToJsonElement(text).jsonArray.associateTo(linkedMapOf()) { row ->
                val (id, name, last, before) = row.jsonArray.map { it.jsonPrimitive.content }
                NoticeSubject(id, names.entries.first { it.value == name }.key) to
                    Seen(last, before.ifEmpty { null })
            }
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: IndexOutOfBoundsException) {
            null
        } catch (_: NoSuchElementException) {
            null
        }
}
