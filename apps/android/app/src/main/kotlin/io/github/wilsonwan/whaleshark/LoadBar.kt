package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/** The width that the words and the button need beside each other, with text of the usual size. */
private val sideBySide = 340.dp

private fun FileBook.words(): String {
    val all = fileSize(size)
    val here = fileSize(held)
    return when (rest) {
        Rest.UNTOUCHED ->
            "Large file: $all. Only the first ${fileSize(HELD_BYTES.toLong())} are shown."
        Rest.LOADING -> "Loading: $here of ${fileSize(reach)}"
        Rest.STOPPED,
        Rest.FAILED -> "Stopped at $here of $all."
        Rest.LOADED -> "$all, ${lines.toLong().grouped()} ${if (lines == 1) "line" else "lines"}"
        Rest.FULL -> "The first $here of $all are shown. More does not fit here."
        Rest.NOT_TEXT -> "Stopped at $here of $all. What follows is not text."
    }
}

private fun String.sentence() = if (last() in ".!?…") this else "$this."

private class BarAction(
    val text: String,
    val tag: String,
    val enabled: Boolean = true,
    val act: () -> Unit,
)

/** Says how large a file is, and loads all of it when asked. */
@Composable
internal fun LoadBar(files: SessionFiles, book: FileBook, list: LazyListState) {
    val scope = rememberCoroutineScope()
    val costly by files.machine.costly.collectAsState(false)
    val isEndInSight by
        remember(book, list) {
            derivedStateOf {
                (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1) >= book.lines - 1
            }
        }
    val failure = files.failure?.takeIf { files.failsHere && files.connected }
    val isLoading = book.rest == Rest.LOADING && failure == null
    val here = "${fileSize(book.held)} of ${fileSize(book.reach)}"
    val action =
        when {
            failure != null -> BarAction("Try again", "files-retry") { files.retry() }
            isLoading -> BarAction("Stop", "file-load-stop") { files.stop() }
            book.canLoad ->
                BarAction(
                    when {
                        book.rest != Rest.UNTOUCHED -> "Load the rest"
                        book.reach < book.size -> "Load ${fileSize(book.reach)}"
                        else -> "Load all"
                    },
                    "file-load-start",
                    files.connected,
                ) {
                    files.load()
                }
            book.changed && book.rest in setOf(Rest.UNTOUCHED, Rest.STOPPED) -> null
            else ->
                BarAction(if (isEndInSight) "First line" else "Last line", "file-last-line") {
                    val line = if (isEndInSight) 0 else maxOf(0, book.lines - 1)
                    scope.launch { list.scrollToItem(line) }
                }
        }
    val words: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier, Arrangement.spacedBy(4.dp)) {
            Text(
                failure?.let {
                    "${files.message(it).sentence()} ${fileSize(book.held)} of " +
                        "${fileSize(book.size)} are loaded."
                } ?: book.words(),
                if (isLoading) Modifier
                else Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodyMedium,
            )
            if (isLoading)
                LinearProgressIndicator(
                    { book.held.toFloat() / book.reach },
                    Modifier.fillMaxWidth().semantics {
                        contentDescription = "Loading the file"
                        stateDescription = here
                    },
                )
            if (book.canLoad && failure == null && costly)
                Text(
                    "You are on mobile data or a metered network. This uses about " +
                        "${fileSize(book.reach - book.held)}.",
                    style = MaterialTheme.typography.bodySmall,
                )
            if (book.canLoad && !files.connected) Caption("Not connected")
        }
    }
    val button: @Composable () -> Unit = {
        action?.let { Action(it.text, it.tag, enabled = it.enabled, onClick = it.act) }
    }
    val half = LocalWindowInfo.current.containerDpSize.height / 2
    BoxWithConstraints(
        Modifier.fillMaxWidth()
            .testTag("file-load")
            .heightIn(max = half)
            .verticalScroll(rememberScrollState())
            .padding(vertical = 4.dp)
    ) {
        if (maxWidth < sideBySide * LocalDensity.current.fontScale)
            Column {
                words(Modifier.fillMaxWidth())
                button()
            }
        else
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                words(Modifier.weight(1f))
                button()
            }
    }
}
