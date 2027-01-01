package io.github.wilsonwan.whaleshark

import org.intellij.markdown.MarkdownElementTypes as Block
import org.intellij.markdown.ast.ASTNode

internal const val FORMULA = "formula"

private val displayPrefix = Regex("""[> \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?""")
private val quoteMarker = Regex("""[ \t]*> ?""")
private val shellPath = Regex("""(?:[A-Za-z_]\w*|\{[^{}\s]+\})(?:[/:@][^\s$]*|[=-])?""")
private val variableOrPrice =
    Regex("""(?:[A-Za-z_]\w+|\{[^{}\s]+\}|\d+(?:[.,]\d+)?)(?:\s[^\\^+=]*)?""")

internal fun String.displayMath() = startsWith("$$") || startsWith("\\[")

private fun ASTNode.literal(mask: BooleanArray) {
    when (type) {
        Block.CODE_BLOCK,
        Block.CODE_FENCE,
        Block.CODE_SPAN,
        Block.LINK_DESTINATION -> mask.fill(true, startOffset, endOffset)
        else -> children.forEach { it.literal(mask) }
    }
}

internal class FormulaRanges(
    val masked: String,
    val ranges: List<IntRange> = emptyList(),
)

private fun String.linePrefix(at: Int) = substring(lastIndexOf('\n', at - 1) + 1, at)

internal fun String.formulaLines(range: IntRange, emit: (Int, Int) -> Unit) {
    val until = range.last + 1
    val depth =
        if (startsWith("$$", range.first) || startsWith("\\[", range.first))
            linePrefix(range.first).count { it == '>' }
        else 0
    var start = range.first
    while (depth > 0) {
        val newline = indexOf('\n', start)
        if (newline !in range) break
        emit(start, newline + 1)
        start = newline + 1
        for (level in 0 until depth) {
            val marker = quoteMarker.matchAt(this, start) ?: break
            start = marker.range.last + 1
        }
    }
    emit(start, until)
}

internal fun String.formulas(root: ASTNode, streaming: Boolean): FormulaRanges {
    if ('$' !in this && "\\(" !in this && "\\[" !in this) return FormulaRanges(this)
    val literal = BooleanArray(length)
    root.literal(literal)
    val mask = toCharArray()
    val ranges = mutableListOf<IntRange>()
    var at = 0
    while (at < length) {
        val dollar = this[at] == '$'
        if (literal[at] || (!dollar && this[at] != '\\')) {
            at++
            continue
        }
        val pair = startsWith("$$", at) || startsWith("\\[", at)
        val display = pair && displayPrefix.matches(linePrefix(at))
        if (pair && !display || !dollar && !display && !startsWith("\\(", at)) {
            at += 2
            continue
        }
        if (
            dollar &&
                !display &&
                (getOrNull(at - 1) == '$' || getOrNull(at + 1)?.isWhitespace() != false)
        ) {
            at++
            continue
        }
        val start = at + if (display || !dollar) 2 else 1
        val close =
            when {
                dollar && display -> "$$"
                dollar -> "$"
                display -> "\\]"
                else -> "\\)"
            }
        var end = start
        while (end < length && !startsWith(close, end)) {
            if (this[end] == '`' || literal[end]) break
            if (!display && (this[end] == '\n' || startsWith("\\(", end))) break
            if (display && (startsWith("\\[", end) || startsWith("~~~", end))) break
            end += if (this[end] == '\\' && getOrNull(end + 1) != '\n') 2 else 1
        }
        val body = substring(start, end.coerceAtMost(length))
        val after = end + close.length
        val next = getOrNull(after)
        val closed =
            end < length &&
                startsWith(close, end) &&
                body.isNotBlank() &&
                when {
                    display ->
                        substring(after, indexOf('\n', after).let { if (it < 0) length else it })
                            .isBlank()
                    !dollar -> true
                    this[end - 1].isWhitespace() || next == '$' || next?.isDigit() == true -> false
                    next == '_' || next == '{' || next?.isLetter() == true ->
                        !shellPath.matches(body)
                    else -> true
                }
        if (closed) {
            ranges.add(at until after)
            mask.fill('x', at, after)
            at = after
        } else if (
            streaming && end >= length && (display || !dollar || !variableOrPrice.matches(body))
        ) {
            mask.fill('x', at)
            break
        } else at = start
    }
    return FormulaRanges(mask.concatToString(), ranges)
}
