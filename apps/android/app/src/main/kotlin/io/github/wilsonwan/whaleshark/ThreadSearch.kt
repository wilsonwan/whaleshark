package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val ThreadItem.thread
    get() =
        when (this) {
            is ThreadItem.Thread -> thread
            is ThreadItem.Request -> thread
            is ThreadItem.Asked -> thread
            is ThreadItem.Coordinator,
            is ThreadItem.Heading -> null
        }

/**
 * The groups with the rows of the threads that have [words] in their name, whatever their case,
 * accents and outer spaces. Blank words leave all as it is.
 */
internal fun List<ThreadSection>.named(words: String): List<ThreadSection> {
    val sought = words.trim().folded()
    if (sought.isEmpty()) return this
    return mapNotNull { section ->
        val rows =
            section.rows.filter { row ->
                row.items.any { sought in it.thread?.title.orEmpty().folded() }
            }
        if (rows.isEmpty()) null else ThreadSection(section.group, rows)
    }
}

/** The search in the list of threads of one project. */
@Stable
internal class ThreadSearch {
    /** What is typed, or null while the search is closed. */
    var text by mutableStateOf<String?>(null)
        private set

    val words
        get() = text?.trim().orEmpty()

    /** Whether it was just opened, so that it takes the focus. */
    private var starts = false

    fun open() {
        starts = true
        text = ""
    }

    fun close() {
        text = null
    }

    @Composable
    fun header(): HeaderSearch? {
        val typed = text ?: return null
        val returns = !starts
        SideEffect { starts = false }
        return HeaderSearch(
            typed,
            "Search threads",
            "threads-search",
            { text = it },
            returns = returns,
            close = ::close,
        )
    }
}

internal fun searchThreadsAction(open: () -> Unit) =
    HeaderAction(LineIcons.search, "Search threads", "threads-search-open", onClick = open)

internal fun LazyListScope.noThreadNamed(words: String) =
    nothing("No thread has \u201c${words.oneLine()}\u201d in its name.")
