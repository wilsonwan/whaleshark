package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontStyle
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.WhalesharkColors

internal enum class Ink(val token: ColorToken) {
    KEYWORD(ColorTokens.synKw),
    STRING(ColorTokens.synStr),
    NUMBER(ColorTokens.synNum),
    COMMENT(ColorTokens.synComment);

    fun style(colors: WhalesharkColors) =
        SpanStyle(
            color = colors[token],
            fontStyle = if (this == COMMENT && colors.italicComments) FontStyle.Italic else null,
        )
}

internal data class Inked(val start: Int, val end: Int, val ink: Ink)

private class CodeLanguage(
    val keywords: Set<String>,
    val lineComment: String? = null,
    val blockComments: Boolean = false,
    val quotes: String = "\"'",
)

private fun words(text: String) = text.split(' ').toSet()

private val curly =
    CodeLanguage(
        words(
            "abstract as async await break case catch class const continue debugger def default defer " +
                "delete do else enum export extends extern false final finally fn for from fun func " +
                "function get go if impl implements import in inline instanceof interface internal is " +
                "let match mod mut namespace new nil null object of open operator override package " +
                "private protected protocol pub public readonly return sealed select self set static " +
                "struct super suspend switch template this throw throws trait true try type typealias " +
                "typedef typeof undefined union unsafe use using val var virtual void when where while " +
                "with yield"
        ),
        "//",
        blockComments = true,
        quotes = "\"'`",
    )
private val hashed =
    CodeLanguage(
        words(
            "and as assert async await begin break case class continue def del do done elif else elsif " +
                "end ensure esac except export False fi finally for from function global if import in " +
                "is lambda local module next nil None nonlocal not or pass raise require rescue return " +
                "self then True try unless until when while with yield"
        ),
        "#",
    )
private val query =
    CodeLanguage(
        words(
                "add all alter and as asc between by case check column commit constraint create cross " +
                    "default delete desc distinct drop else end exists foreign from full group having if " +
                    "in index inner insert into is join key left like limit not null on or order outer " +
                    "primary references right rollback select set table then transaction trigger union " +
                    "unique update using values view when where with"
            )
            .let { words -> words + words.map(String::uppercase) },
        "--",
        blockComments = true,
    )
private val literals = words("true false null")
private val plainData = CodeLanguage(literals, quotes = "\"")
private val styles = CodeLanguage(emptySet(), blockComments = true)
private val settings = CodeLanguage(literals, "#")

private val languages =
    listOf(
            "js jsx ts tsx mjs cjs mts cts java kt kts swift go rs c h cc cpp hpp m cs scala dart php " +
                "groovy gradle proto zig" to curly,
            "py rb sh bash zsh fish pl r" to hashed,
            "sql" to query,
            "json jsonc" to plainData,
            "css scss less" to styles,
            "yml yaml toml ini conf" to settings,
        )
        .flatMap { (endings, language) -> endings.split(' ').map { it to language } }
        .toMap()

internal fun fencedColours(language: String?, text: String): List<Inked> {
    val extension =
        when (val name = language?.lowercase()) {
            "javascript" -> "js"
            "typescript" -> "ts"
            "kotlin" -> "kt"
            "rust" -> "rs"
            "golang" -> "go"
            "c++" -> "cpp"
            "csharp",
            "c#" -> "cs"
            "python" -> "py"
            "ruby" -> "rb"
            "perl" -> "pl"
            "shell" -> "sh"
            null -> return emptyList()
            else -> name
        }
    val colours = CodeColours("answer.$extension")
    if (!colours.known) return emptyList()
    return buildList {
        var offset = 0
        var comment = false
        for (line in text.lineSequence()) {
            val (spans, next) = colours.of(line, comment)
            for (span in spans) add(Inked(offset + span.start, offset + span.end, span.ink))
            comment = next
            offset += line.length
            if (text.startsWith("\r\n", offset)) offset++
            offset++
        }
    }
}

/** Finds what to colour in the code of one file, line after line. */
internal class CodeColours(path: String) {
    private val language = languages[path.substringAfterLast('.', "").lowercase()]

    /** False when the code stays plain. */
    val known
        get() = language != null

    /** [inComment] says that the line starts in a comment, and the result whether the next does. */
    fun of(line: String, inComment: Boolean = false): Pair<List<Inked>, Boolean> {
        val language = language ?: return emptyList<Inked>() to false
        val found = mutableListOf<Inked>()
        var at = 0
        var commented = inComment
        var openApostrophe = false
        while (at < line.length) {
            val char = line[at]
            val start = at
            when {
                commented -> {
                    val end = line.indexOf("*/", at)
                    at = if (end < 0) line.length else end + 2
                    commented = end < 0
                    found += Inked(start, at, Ink.COMMENT)
                }
                language.startsComment(line, at) -> {
                    at = line.length
                    found += Inked(start, at, Ink.COMMENT)
                }
                language.blockComments && line.startsWith("/*", at) -> {
                    val end = line.indexOf("*/", at + 2)
                    at = if (end < 0) line.length else end + 2
                    commented = end < 0
                    found += Inked(start, at, Ink.COMMENT)
                }
                char in language.quotes -> {
                    val end = if (char == '\'' && openApostrophe) null else line.closing(char, at)
                    // What follows an apostrophe that nothing closes holds no other that is closed.
                    openApostrophe = openApostrophe || char == '\'' && end == null
                    at = end ?: if (char == '\'') at + 1 else line.length
                    if (end != null || char != '\'') found += Inked(start, at, Ink.STRING)
                }
                char.isLetterOrDigit() || char == '_' || char == '$' || char == '@' -> {
                    while (at < line.length && line[at].isInWord(char.isDigit())) at++
                    if (at == start) at++
                    if (char.isDigit()) found += Inked(start, at, Ink.NUMBER)
                    else if (line.substring(start, at) in language.keywords)
                        found += Inked(start, at, Ink.KEYWORD)
                }
                else -> at++
            }
        }
        return found to commented
    }
}

private fun CodeLanguage.startsComment(line: String, at: Int): Boolean {
    val sign = lineComment ?: return false
    return line.startsWith(sign, at) && (sign != "#" || at == 0 || line[at - 1].isWhitespace())
}

private fun Char.isInWord(number: Boolean) =
    isLetterOrDigit() || this == '_' || this == '$' || (number && this == '.')

private fun String.closing(quote: Char, from: Int): Int? {
    var at = from + 1
    while (at < length) {
        if (this[at] == '\\') at++ else if (this[at] == quote) return at + 1
        at++
    }
    return null
}
