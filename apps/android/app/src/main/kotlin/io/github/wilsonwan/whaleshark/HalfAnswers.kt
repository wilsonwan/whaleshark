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
        val prefilled: Boolean = false,
    )

    private val entries = LinkedHashMap<AnswerKey, Entry>()

    private fun RequestDetails.Questions.signature(): Int {
        if (questions.any { it.piDialog != null }) return toString().hashCode()
        return questions
            .joinToString(prefix = "Questions(questions=[", postfix = "])") {
                it.toString().removeSuffix(", piDialog=null)") + ")"
            }
            .hashCode()
    }

    fun keep(key: AnswerKey, asked: RequestDetails.Questions, responses: List<Response>) {
        entries.remove(key)
        val editor = asked.questions.singleOrNull()?.takeIf { it.piDialog?.method == "editor" }
        val prefilled = editor != null && responses.singleOrNull()?.written?.text == editor.body
        if (prefilled && responses.single().written.chips.isEmpty()) return
        if (editor == null && responses.all { it.selected.isEmpty() && it.written.empty }) return
        entries[key] = Entry(asked.signature(), responses, prefilled = prefilled)
        if (entries.size > MOST_REQUESTS) discard(entries.keys.first())
    }

    /** Restores matching answers, starting a new editor with its supplied text. */
    fun of(key: AnswerKey, asked: RequestDetails.Questions): List<Response> {
        val entry = entries[key]
        if (
            entry != null &&
                entry.questions == asked.signature() &&
                entry.responses.size == asked.questions.size
        )
            return entry.responses
        return asked.questions.map { question ->
            if (question.piDialog?.method == "editor") Response(written = Draft(question.body))
            else Response()
        }
    }

    /** What the person wrote for [key], without the options they chose. */
    fun written(key: AnswerKey) =
        entries[key]?.takeUnless { it.prefilled }?.responses.orEmpty().map { it.written.text }

    fun writtenCount(machine: String) = entries.count { (key, entry) ->
        key.machine == machine && entry.responses.any { !it.written.empty }
    }

    fun chips(key: AnswerKey) = entries[key]?.responses.orEmpty().flatMap { it.written.chips }

    fun restored(machine: String) =
        entries.keys.filter { it.machine == machine && entries.getValue(it).restored }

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
        if (entry.prefilled) put("prefilled", true)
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
                entries[key] =
                    Entry(
                        row.needed("questions").toInt(),
                        responses,
                        restored = true,
                        prefilled = row["prefilled"] == JsonPrimitive(true),
                    )
        }
    }
}

internal const val MOST_REQUESTS = 16

/** Android fails an app that saves too much; its limit is about one megabyte for everything. */
private const val MOST_SAVED = 100_000
