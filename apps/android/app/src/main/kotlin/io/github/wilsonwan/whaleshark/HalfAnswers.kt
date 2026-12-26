package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import kotlinx.serialization.json.*

internal data class AnswerKey(
    val machine: String,
    val session: String,
    val epoch: String,
    val request: String,
    val at: Long,
) {
    constructor(
        machine: String,
        session: String,
        epoch: String,
        request: SessionRequest,
    ) : this(machine, session, epoch, request.id, request.at)

    constructor(
        row: JsonObject
    ) : this(
        row.needed("machine"),
        row.needed("session"),
        row.needed("epoch"),
        row.needed("request"),
        row.needed("at").toLong(),
    )

    val box = DraftKey(machine, session)

    fun writeTo(row: JsonObjectBuilder) {
        row.put("machine", machine)
        row.put("session", session)
        row.put("epoch", epoch)
        row.put("request", request)
        row.put("at", at)
    }
}

/**
 * What the person chose and wrote in questions that wait for an answer. Only questions go here, so
 * a secret never does.
 */
internal class HalfAnswers {
    private class Entry(
        val questions: Int,
        val responses: List<Response>,
        var restored: Boolean = false,
    )

    private val entries = LinkedHashMap<AnswerKey, Entry>()

    fun keep(key: AnswerKey, asked: RequestDetails.Questions, responses: List<Response>) {
        entries.remove(key)
        if (responses.all { it.selected.isEmpty() && it.written.empty }) return
        entries[key] = Entry(asked.toString().hashCode(), responses)
        if (entries.size > MOST_REQUESTS) discard(entries.keys.first())
    }

    /** The answers to [asked] so far, which are empty when the questions are not the same. */
    fun of(key: AnswerKey, asked: RequestDetails.Questions): List<Response> {
        val entry = entries[key]
        val size = asked.questions.size
        val same = entry?.questions == asked.toString().hashCode() && entry.responses.size == size
        return if (entry != null && same) entry.responses else List(size) { Response() }
    }

    /** What the person wrote for [key], without the options they chose. */
    fun written(key: AnswerKey) = entries[key]?.responses.orEmpty().map { it.written.text }

    fun writtenCount(machine: String) = entries.count { (key, entry) ->
        key.machine == machine && entry.responses.any { !it.written.empty }
    }

    fun chips(key: AnswerKey) = entries[key]?.responses.orEmpty().flatMap { it.written.chips }

    fun restored(machine: String, epoch: String) =
        entries.keys.filter {
            it.machine == machine && it.epoch == epoch && entries.getValue(it).restored
        }

    fun opened(key: AnswerKey) {
        entries[key]?.restored = false
    }

    fun forget(key: AnswerKey) {
        entries.remove(key)
    }

    private fun discard(key: AnswerKey) {
        chips(key).forEach(UploadChip::discard)
        forget(key)
    }

    fun removeMachine(id: String) {
        entries.keys.filter { it.machine == id }.forEach(::discard)
    }

    /** The newest answers that fit in what Android keeps for a closed app. */
    fun save(): String {
        var room = MOST_SAVED
        val kept =
            entries.entries.reversed().map(::write).takeWhile {
                room -= it.toString().length
                room >= 0
            }
        return JsonArray(kept.reversed()).toString()
    }

    private fun write(saved: Map.Entry<AnswerKey, Entry>) = buildJsonObject {
        val (key, entry) = saved
        key.writeTo(this)
        put("questions", entry.questions)
        putJsonArray("responses") {
            for (response in entry.responses) addJsonObject {
                putJsonArray("selected") { response.selected.forEach { add(it) } }
                put("written", response.written.text)
                if (response.written.chips.isNotEmpty())
                    put("draft", response.written.saved().encode())
            }
        }
    }

    /** Takes back what [save] gave. Answers the app still has are newer and stay. */
    fun restore(saved: String) {
        for (element in Json.parseToJsonElement(saved).jsonArray) {
            val row = element.jsonObject
            val key = AnswerKey(row)
            val responses =
                row.getValue("responses").jsonArray.map { response ->
                    val fields = response.jsonObject
                    Response(
                        fields.getValue("selected").jsonArray.mapTo(LinkedHashSet()) {
                            it.jsonPrimitive.content
                        },
                        fields["draft"]?.let { savedText(it.jsonObject).draft() }
                            ?: Draft(fields.getValue("written").jsonPrimitive.content),
                    )
                }
            if (key !in entries)
                entries[key] = Entry(row.needed("questions").toInt(), responses, restored = true)
        }
    }
}

internal const val MOST_REQUESTS = 16

/** Android fails an app that saves too much; its limit is about one megabyte for everything. */
private const val MOST_SAVED = 100_000
