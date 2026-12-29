package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ContentKind
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val TOO_LARGE = "This file is too large to copy."

/** Copies the whole text of an open file. It ends when the file is left. */
@Stable
internal class ContentsCopy(
    private val files: SessionFiles,
    private val book: FileBook,
    private val scope: CoroutineScope,
    private val take: (String) -> Boolean,
) {
    private var job: Job? = null
    var reading by mutableStateOf(false)
        private set

    var copied by mutableStateOf(false)
        private set

    /** Why nothing was copied. */
    var problem by mutableStateOf<String?>(null)
        private set

    fun start() {
        if (reading) return
        job?.cancel()
        copied = false
        problem = TOO_LARGE.takeUnless { book.fitsInMemory }
        if (problem != null) return
        job = scope.launch {
            reading = true
            val text =
                try {
                    files.whole(book)
                } finally {
                    reading = false
                }
            problem =
                if (text == null) "The contents could not be read, so nothing was copied."
                else if (!take(text)) "This phone could not copy so much text." else null
            if (problem != null) return@launch
            copied = true
            delay(2.seconds)
            copied = false
        }
    }
}

/** Null when the file has no text to copy. */
@Composable
internal fun rememberContentsCopy(files: SessionFiles, book: FileBook): ContentsCopy? {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val copy = remember { ContentsCopy(files, book, scope, context::copyText) }
    return copy.takeIf { book.version != null && book.kind == ContentKind.TEXT && book.size > 0 }
}

internal fun ContentsCopy.action(large: Boolean): HeaderAction {
    val icon = if (copied) LineIcons.check else LineIcons.clipboardCopy
    val label = if (copied) "Copied" else "Copy contents"
    val tag = "copy-contents"
    return HeaderAction(tag, MenuEntry(label, icon, tag = tag, act = ::start)) { shape ->
        Box {
            RoundAction(
                icon,
                if (large) "$label. $TOO_LARGE" else label,
                tag,
                muted = large,
                shape = shape,
                onClick = ::start,
            )
            if (reading)
                CircularProgressIndicator(
                    Modifier.matchParentSize().padding(4.dp).semantics {
                        contentDescription = "Copying"
                    },
                    strokeWidth = 2.dp,
                )
            if (copied)
                Box(
                    Modifier.matchParentSize().testTag("contents-copied").semantics {
                        liveRegion = LiveRegionMode.Polite
                        contentDescription = "Contents copied"
                    }
                )
        }
    }
}

@Composable
internal fun ContentsCopy.Problem() {
    problem?.let {
        Text(
            it,
            Modifier.padding(8.dp).testTag("copy-problem").semantics {
                liveRegion = LiveRegionMode.Polite
            },
        )
    }
}
