package io.github.wilsonwan.whaleshark.protocol

import java.text.Normalizer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The most terms of one list. */
const val WORD_LIST_LIMIT = 500

/** The most wrong spellings kept for one term. */
const val MAX_HEARD_AS = 8

private const val MAX_SPELLING_LENGTH = 64
private const val MAX_SPELLING_UNITS = 128
private const val MAX_SPELLING_WORDS = 4

/** A term of a word list, and what dictation tends to write instead. */
data class WordListTerm(val id: String, val term: String, val heardAs: List<String>)

/** The person's own list when [project] is null. */
data class WordList(val project: String?, val terms: List<WordListTerm>)

/** The list that changed. Its terms have to be read again. */
data class WordListChanged(val project: String?)

private fun Fields.owner() =
    orNull("project") { value, path -> readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH) }

internal fun readWordListTerm(f: Fields): WordListTerm {
    f.count("updated")
    val heard = f.array("heardAs")
    if (heard.size > MAX_HEARD_AS) invalid(f.at("heardAs"), "unexpected number of entries")
    return WordListTerm(
        f.text("id", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
        f.text("term", MAX_SPELLING_LENGTH),
        heard.mapIndexed { i, value ->
            readText(value, "${f.at("heardAs")}[$i]", MAX_SPELLING_LENGTH)
        },
    )
}

internal fun readWordList(f: Fields) =
    WordList(f.owner(), f.list("terms", max = WORD_LIST_LIMIT, read = ::readWordListTerm))

/** Null for any other event. */
fun readWordListChanged(event: Event): WordListChanged? =
    if (event.name != "dictation.wordListChanged") null
    else WordListChanged(Fields(event.data, "data").owner())

enum class SpellingProblem {
    LENGTH,
    HIDDEN,
    NO_LETTER,
    WORDS,
}

private val spaces = Regex("\\s+")
private val spokenWord = Regex("[\\p{L}\\p{Nd}]+(?:['._/-][\\p{L}\\p{Nd}]+)*")

/** The [text] as the server keeps it. */
fun spelling(text: String): String =
    Normalizer.normalize(text, Normalizer.Form.NFC).trim().replace(spaces, " ")

/** Why the server would not take [text] in a word list, or null when it does. */
fun spellingProblem(text: String): SpellingProblem? {
    val kept = spelling(text)
    return when {
        !isText(text) -> SpellingProblem.HIDDEN
        kept.isEmpty() ||
            kept.length > MAX_SPELLING_UNITS ||
            kept.codePointCount(0, kept.length) > MAX_SPELLING_LENGTH -> SpellingProblem.LENGTH
        !spokenWord.containsMatchIn(kept) -> SpellingProblem.NO_LETTER
        spokenWord.findAll(kept).count() > MAX_SPELLING_WORDS -> SpellingProblem.WORDS
        else -> null
    }
}

private fun isText(text: String) =
    text.codePoints().allMatch {
        it !in 0xD800..0xDFFF && !Character.isISOControl(it) && it != 0x2028 && it != 0x2029
    }

private fun owner(project: String?) = project?.let { JsonPrimitive(entityId(it)) } ?: JsonNull

private fun termFields(term: String?, heardAs: List<String>?): JsonObject = buildJsonObject {
    require(heardAs == null || heardAs.size <= MAX_HEARD_AS)
    if (term != null) put("term", term)
    if (heardAs != null) put("heardAs", JsonArray(heardAs.map(::JsonPrimitive)))
}

/** The person's own list when [project] is null. */
fun wordList(project: String?) =
    SessionCall(
        SessionMethods.dictationWordList,
        JsonObject(mapOf("project" to owner(project))),
    )

fun addTerm(project: String?, term: String, heardAs: List<String>) =
    SessionCall(
        SessionMethods.dictationAddTerm,
        JsonObject(mapOf("project" to owner(project)) + termFields(term, heardAs)),
    )

private fun wordTarget(id: String, original: WordListTerm?) = buildJsonObject {
    put("id", entityId(id))
    if (original != null) put("original", termFields(original.term, original.heardAs))
}

/** What is null stays as it is. */
fun updateTerm(id: String, term: String?, heardAs: List<String>?, original: WordListTerm? = null) =
    SessionCall(
        SessionMethods.dictationUpdateTerm,
        JsonObject(wordTarget(id, original) + termFields(term, heardAs)),
    )

fun removeTerm(id: String, original: WordListTerm? = null) =
    SessionCall(
        SessionMethods.dictationRemoveTerm,
        wordTarget(id, original),
    )
