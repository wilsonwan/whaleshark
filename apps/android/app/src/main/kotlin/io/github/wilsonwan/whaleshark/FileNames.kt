package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString

/** Marks a word that looks like the name of a file. */
internal const val NAME = "name"
internal const val CAPTION_NAME = "caption-name"

private const val LONGEST_NAME = 1000
private const val MARKS_BEFORE = "([{"
private const val MARKS_AFTER = ")]},.;:!?…"
private val word = Regex("[^\\s\"'`“”‘’«»<>|*]+")
private val closingTag = Regex("/[A-Za-z][\\w.:-]*")
private val elsewhere = Regex("^([a-z][a-z0-9+.-]+://|www\\.|mailto:)", RegexOption.IGNORE_CASE)
private val extension = Regex("[^/\\\\]\\.[A-Za-z][A-Za-z0-9_]{0,11}$")
private val codeName = Regex("\\.?[A-Za-z][\\w-]*")

internal data class NamedWord(val start: Int, val end: Int, val place: FilePlace)

/** The file and line that [word] names, or null when it does not look like the name of a file. */
internal fun namedPlace(word: String, alone: Boolean = false): FilePlace? {
    if (word.length > LONGEST_NAME || elsewhere.containsMatchIn(word)) return null
    val line = lineOf(word)
    val name = word.removeSuffix(line?.value.orEmpty())
    val folder = name.lastIndexOfAny(charArrayOf('/', '\\'))
    val named =
        extension.containsMatchIn(name) ||
            isMediaName(name) && name.lastIndexOf('.') > 0 ||
            folder != -1 && folder < name.lastIndex ||
            alone && codeName.matches(name)
    return if (named) FilePlace(name, line?.groupValues?.get(1)?.toLong()) else null
}

/**
 * The words of [text] that look like the name of a file. Whether there is such a file is not known
 * here. With [code], a word by itself without an ending counts too, such as `Makefile`.
 */
internal fun namedWords(text: String, code: Boolean = false): List<NamedWord> =
    word
        .findAll(text)
        .mapNotNull { found ->
            if (found.value.length > LONGEST_NAME) return@mapNotNull null
            if (text.getOrNull(found.range.first - 1) == '<' && closingTag.matches(found.value))
                return@mapNotNull null
            val open = found.value.trimStart { it in MARKS_BEFORE }
            val start = found.range.last + 1 - open.length
            val name =
                if (extension.containsMatchIn(open)) open else open.trimEnd { it in MARKS_AFTER }
            namedPlace(name, code && found.value == text)?.let {
                NamedWord(start, start + name.length, it)
            }
        }
        .toList()

/** Marks the words that look like names of files, where no link of the text stands already. */
internal fun AnnotatedString.withNames(): AnnotatedString {
    val links =
        listOf("address", FILE, CAPTION_FILE, TARGET, THREAD, FORMULA).flatMap {
            getStringAnnotations(it, 0, length)
        }
    val captions = getStringAnnotations(CAPTION, 0, length)
    val codes = getStringAnnotations(CODE, 0, length)
    val names = buildList {
        addAll(
            namedWords(text).filter { word ->
                codes.none { it.start < word.end && word.start < it.end }
            }
        )
        for (code in codes) for (word in
            namedWords(text.substring(code.start, code.end), true)) add(
            word.copy(start = code.start + word.start, end = code.start + word.end)
        )
    }
        .filter { name -> links.none { it.start < name.end && name.start < it.end } }
    if (names.isEmpty()) return this
    return buildAnnotatedString {
        append(this@withNames)
        for (name in names) addStringAnnotation(
            if (captions.any { it.start < name.end && name.start < it.end }) CAPTION_NAME else NAME,
            text.substring(name.start, name.end),
            name.start,
            name.end,
        )
    }
}
