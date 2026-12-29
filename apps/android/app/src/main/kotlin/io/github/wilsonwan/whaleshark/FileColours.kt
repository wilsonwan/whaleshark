package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

private const val LARGEST = 1024 * 1024
private const val MOST_LINES = 20_000

/** The colours of the code in a file. Each line is read once, after it is there. */
internal class FileColours(private val book: FileBook) {
    private val code = CodeColours(book.path)
    private var inComment = false

    /** For each line from the first on, as far as they are known. */
    var lines by mutableStateOf(emptyList<List<Inked>>())
        private set

    val tooLarge
        get() = code.known && (book.size > LARGEST || book.lines > MOST_LINES)

    /** Colours what is there and then each page that is added. */
    suspend fun follow(worker: CoroutineDispatcher) {
        if (!code.known) return
        snapshotFlow { book.revision }
            .collect {
                if (tooLarge) {
                    lines = emptyList()
                    return@collect
                }
                val before = lines
                val texts = book.fullLines(before.size)
                if (texts.isEmpty()) return@collect
                val (all, open) =
                    withContext(worker) {
                        var open = inComment
                        val found = texts.map { text ->
                            val (inked, after) = code.of(text, open)
                            open = after
                            inked.upTo(text.drawnPart().length)
                        }
                        before + found to open
                    }
                lines = all
                inComment = open
            }
    }
}

private fun List<Inked>.upTo(end: Int) =
    if (none { it.end > end }) this
    else mapNotNull { if (it.start >= end) null else it.copy(end = minOf(it.end, end)) }
