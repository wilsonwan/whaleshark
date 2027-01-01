package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.hideKeys
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

internal data class WrittenPull(
    val title: String,
    val body: String,
    val base: String,
    val draft: Boolean,
    val message: String,
    val branch: String? = null,
)

/** [changes] is the id of the waiting comment that this one takes the place of, with its text. */
internal data class WrittenComment(
    val path: String,
    val place: LinePlace,
    val text: String,
    val changes: Pair<Long, String>?,
)

/**
 * What the person wrote and chose for the changes of one session. [known] are the files there were
 * to choose from when the chooser was open or a selection was made.
 */
internal data class WrittenWork(
    val message: String? = null,
    val left: Set<String> = emptySet(),
    val included: Set<String> = emptySet(),
    val known: Set<String>? = null,
    val pull: WrittenPull? = null,
    val comment: WrittenComment? = null,
    val otherPulls: List<WrittenPull> = emptyList(),
    val explicitChoice: Boolean = false,
    val restage: Set<String> = emptySet(),
    val reviewedIndex: String? = null,
)

/** What the person wrote about the changes of sessions and did not send. */
internal class HalfWork {
    private data class Key(val machine: String, val session: String)

    private val entries = LinkedHashMap<Key, () -> WrittenWork>()

    fun of(machine: String, session: String) = entries[Key(machine, session)]?.invoke()

    /** Asks [now] for the work of the session from now on. */
    fun follow(machine: String, session: String, now: () -> WrittenWork) {
        val key = Key(machine, session)
        entries.remove(key)
        entries[key] = now
    }

    fun removeMachine(id: String) {
        entries.keys.removeAll { it.machine == id }
    }

    /**
     * The work on the sessions opened last that fits in what Android keeps for a closed app,
     * without keys. Of a choice that does not fit it says that there was one, and then no file is
     * chosen.
     */
    fun save(): String {
        var room = MOST_SAVED
        val kept =
            entries.entries
                .reversed()
                .map { (key, now) -> key to now() }
                .filter { (_, work) -> work != WrittenWork() }
                .mapNotNull { (key, work) ->
                    val whole = write(key, work)
                    room -= whole.toString().length
                    if (room >= 0) whole
                    else work.known?.let { write(key, WrittenWork(known = emptySet())) }
                }
        return JsonArray(kept.reversed()).toString()
    }

    /** Takes back what [save] gave. Work the app still has is newer and stays. */
    fun restore(saved: String) {
        for (element in Json.parseToJsonElement(saved).jsonArray) {
            val row = element.jsonObject
            val work = read(row)
            entries.putIfAbsent(Key(row.text("machine"), row.text("session"))) { work }
        }
    }

    private fun write(key: Key, work: WrittenWork) = buildJsonObject {
        put("machine", key.machine)
        put("session", key.session)
        put("message", work.message?.let(::hideKeys))
        put("left", JsonArray(work.left.map(::JsonPrimitive)))
        put("included", JsonArray(work.included.map(::JsonPrimitive)))
        if (work.restage.isNotEmpty()) put("restage", JsonArray(work.restage.map(::JsonPrimitive)))
        work.reviewedIndex?.let { put("reviewedIndex", it) }
        work.known?.let { put("known", JsonArray(it.map(::JsonPrimitive))) }
        if (work.explicitChoice) put("explicitChoice", true)
        work.pull?.let { put("pull", writePull(it)) }
        if (work.otherPulls.isNotEmpty())
            put("otherPulls", JsonArray(work.otherPulls.map(::writePull)))
        work.comment?.let {
            putJsonObject("comment") {
                put("path", it.path)
                put("removed", it.place.removed)
                put("line", it.place.line)
                it.place.startLine?.let { put("startLine", it) }
                it.place.origin?.let { put("origin", it) }
                put("code", hideKeys(it.place.code))
                put("row", it.place.at)
                put("text", hideKeys(it.text))
                put("id", it.changes?.first)
                put("before", it.changes?.second?.let(::hideKeys))
            }
        }
    }

    private fun read(row: JsonObject) =
        WrittenWork(
            row.getValue("message").jsonPrimitive.contentOrNull,
            row.texts("left"),
            row.texts("included"),
            if ("known" in row) row.texts("known") else null,
            row["pull"]?.jsonObject?.let(::readPull),
            row["comment"]?.jsonObject?.let {
                val place =
                    LinePlace(
                        it.getValue("removed").jsonPrimitive.boolean,
                        it.getValue("line").jsonPrimitive.long,
                        it.text("code"),
                        it.text("row"),
                        it["startLine"]?.jsonPrimitive?.long,
                        it["origin"]?.jsonPrimitive?.content,
                    )
                val changes =
                    it.getValue("id").jsonPrimitive.longOrNull?.let { id ->
                        id to it.text("before")
                    }
                WrittenComment(it.text("path"), place, it.text("text"), changes)
            },
            row["otherPulls"]?.jsonArray.orEmpty().map { readPull(it.jsonObject) },
            row["explicitChoice"]?.jsonPrimitive?.boolean == true,
            if ("restage" in row) row.texts("restage") else emptySet(),
            row["reviewedIndex"]?.jsonPrimitive?.contentOrNull,
        )

    private fun writePull(pull: WrittenPull) = buildJsonObject {
        put("branch", pull.branch?.let(::hideKeys))
        put("title", hideKeys(pull.title))
        put("body", hideKeys(pull.body))
        put("base", hideKeys(pull.base))
        put("draft", pull.draft)
        put("message", hideKeys(pull.message))
    }

    private fun readPull(row: JsonObject) =
        WrittenPull(
            row.text("title"),
            row.text("body"),
            row.text("base"),
            row.getValue("draft").jsonPrimitive.boolean,
            row.text("message"),
            row["branch"]?.jsonPrimitive?.contentOrNull,
        )

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

    private fun JsonObject.texts(name: String) =
        getValue(name).jsonArray.mapTo(LinkedHashSet()) { it.jsonPrimitive.content }
}

/** Android fails an app that saves too much; its limit is about one megabyte for everything. */
private const val MOST_SAVED = 100_000
