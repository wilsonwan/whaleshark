package io.github.wilsonwan.whaleshark.dictation

private val controls = Regex("""\p{Cc}""")
private val leading = Regex("""^[\p{P}\p{Z}\t-\r\uFEFF]""")

class Insertion(original: String, start: Int, end: Int) {
    private fun String.insidePair(index: Int) =
        index in 1 until length && Character.isSurrogatePair(this[index - 1], this[index])

    private val left = minOf(start, end).let { if (original.insidePair(it)) it + 1 else it }
    private val right =
        maxOf(start, end).let { if (original.insidePair(it)) maxOf(left, it - 1) else it }
    private val prefix = original.substring(0, left)
    private val suffix =
        original.substring(right).let {
            if (it.isEmpty() || leading.containsMatchIn(it)) it else " $it"
        }
    private val pieces = mutableListOf<String>()
    private val revised = mutableSetOf<Int>()
    val next
        get() = pieces.size.toLong()

    data class Edit(val text: String, val caret: Int)

    fun insert(text: String): Edit {
        pieces.add(text.replace(controls, " "))
        return render()
    }

    fun revise(piece: Long, text: String): Edit? {
        if (piece !in 0 until next || !revised.add(piece.toInt())) return null
        pieces[piece.toInt()] = text.replace(controls, " ")
        return render()
    }

    private fun render(): Edit {
        val result = StringBuilder(prefix)
        for (piece in pieces) {
            if (
                result.isNotEmpty() &&
                    !result.last().isWhitespace() &&
                    result.last() != '\uFEFF' &&
                    !leading.containsMatchIn(piece)
            )
                result.append(' ')
            result.append(piece)
        }
        val caret = result.length
        return Edit(result.append(suffix).toString(), caret)
    }
}
