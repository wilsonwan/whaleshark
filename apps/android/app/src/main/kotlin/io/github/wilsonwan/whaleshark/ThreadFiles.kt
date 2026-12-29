package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ChangeKind
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.NewsFile
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot

private const val MOST_FILES = 4

/** A [file] that a thread made or changed, with the [title] that the thread had then. */
@Immutable internal data class MadeFile(val file: NewsFile, val title: String)

/** The files under one message, and how many [more] there were that nothing names. */
@Immutable internal data class MadeFiles(val files: List<MadeFile>, val more: Long)

private val TimelineItem.isSentence
    get() = (content as? ItemContent.Agent)?.text?.isNotBlank() == true

private val TimelineItem.news
    get() = (content as? ItemContent.User)?.news

private val TimelineItem.beginsTurn
    get() =
        when (val said = content) {
            is ItemContent.User -> said.startsTurn || said.news != null
            is ItemContent.Notice -> said.startsTurn
            else -> false
        }

private val TimelineItem.endsTurn
    get() =
        content is ItemContent.TurnEnd ||
            content is ItemContent.AgentSwitch ||
            content is ItemContent.SessionMove

/**
 * The files that threads made, by the id of the message that they stand under: the last one of the
 * turn that tells of them. A turn that says nothing, fails or is stopped leaves its files to the
 * next one with news. [ended] says whether the last turn is over, from its message: one that ended
 * well has no item for that. Items before the [boundary] are not next to those after it.
 */
internal fun List<TimelineItem>.madeFiles(
    boundary: Long? = null,
    ended: (TimelineItem) -> Boolean,
): Map<String, MadeFiles> {
    if (none { it.news?.files?.isNotEmpty() == true }) return emptyMap()
    val made = LinkedHashMap<String, MadeFiles>()
    val waiting = LinkedHashMap<Pair<String, String>, MadeFile>()
    var more = 0L
    var told: Long? = null
    var message: TimelineItem? = null
    var before: TimelineItem? = null
    fun leave() {
        told = null
        message = null
    }
    fun end() {
        val turn = told
        val under = message
        leave()
        if (turn == null) return
        more += turn
        if (under == null) return
        if (waiting.isNotEmpty()) made[under.id] = MadeFiles(waiting.values.toList(), more)
        waiting.clear()
        more = 0
    }
    for (item in this) {
        if (boundary != null && item.seq >= boundary && (before?.seq ?: boundary) < boundary) {
            leave()
            waiting.clear()
            more = 0
        }
        before = item
        when {
            item.content is ItemContent.TurnEnd -> leave()
            item.endsTurn -> end()
            item.beginsTurn -> {
                end()
                val news = item.news ?: continue
                told = news.moreFiles
                for (file in news.files) {
                    val title = news.threads.find { it.id == file.thread }?.title.orEmpty()
                    waiting[file.session to file.path] = MadeFile(file, title)
                }
            }
            item.isSentence -> message = item
        }
    }
    if (message?.let(ended) == true) end()
    return made
}

/** Reads where the files stand, each time the conversation changes. */
internal class MadeReader {
    private var rested = -1L

    /**
     * While the session [runs], only what was there before it did so belongs to a turn that is
     * over.
     */
    fun read(snapshot: TimelineSnapshot, runs: Boolean): Map<String, MadeFiles> {
        val whole = !snapshot.detached
        if (whole && !runs) rested = snapshot.items.lastOrNull()?.seq ?: -1
        return snapshot.items.madeFiles(snapshot.pageBoundary) { whole && it.seq <= rested }
    }
}

/** Puts the files below their messages. Those in [opened] show all of them. */
internal fun List<ConversationRow>.withMade(
    made: Map<String, MadeFiles>,
    opened: Set<String>,
): List<ConversationRow> {
    if (made.isEmpty()) return this
    return flatMap { row ->
        val id = if (row.isSentence) made.keys.find(row::holds) else null
        if (id == null) return@flatMap listOf(row)
        val key = "made-$id"
        val files =
            ConversationRow(
                row.item.placeOnly(),
                key = key,
                part = RowPart.MADE,
                opened = key in opened,
                made = made[id],
            )
        listOf(row, files)
    }
}

private fun amount(size: Long) =
    when {
        size == 1L -> "1 byte"
        size < 1024 -> "$size bytes"
        else -> fileSize(size)
    }

private fun String.inSentence() =
    if (getOrNull(1)?.isLowerCase() == true) replaceFirstChar(Char::lowercase) else this

/** The files that came out of threads, below the message that tells of it. */
@Composable
internal fun ThreadFiles(row: ConversationRow, toggle: () -> Unit) {
    val made = row.made ?: return
    val several = remember(made) { made.files.distinctBy { it.file.thread }.size > 1 }
    val hidden = (made.files.size - MOST_FILES).coerceAtLeast(0) + made.more
    Column(Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag(row.key)) {
        Column(
            Modifier.fillMaxWidth().semantics {
                contentDescription = "Files from this result"
                isTraversalGroup = true
            },
            Arrangement.spacedBy(8.dp),
        ) {
            for (one in if (row.opened) made.files else made.files.take(MOST_FILES)) key(
                one.file.session,
                one.file.path,
            ) {
                FileCard(one, several)
            }
        }
        if (row.opened && made.more > 0)
            Caption(
                if (made.more == 1L) "1 more file was changed. It is in the threads."
                else "${made.more} more files were changed. They are in the threads.",
                Modifier.padding(top = 12.dp).testTag("more-files"),
            )
        if (hidden > 0)
            TextButton(
                toggle,
                Modifier.heightIn(min = touchTarget).testTag("toggle-files").semantics {
                    stateDescription = row.opened.words
                },
            ) {
                Text(
                    when {
                        row.opened -> "Show fewer files"
                        hidden == 1L -> "Show 1 more file"
                        else -> "Show $hidden more files"
                    },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = quietText,
                )
            }
    }
}

@Composable
private fun FileCard(made: MadeFile, several: Boolean) {
    val file = made.file
    val threads = LocalChatThreads.current
    val title =
        if (threads == null) made.title
        else
            rememberFace(
                    threads,
                    remember(made) { ThreadMention(file.thread, file.session, made.title) },
                )
                .title
    val thread = remember(title) { revealHidden(title.oneLine()) }
    val name = remember(file.path) { fileLabel(nameOf(file.path)) }
    val kind = remember(file) { kindOfFile(file.path, file.mediaType) }
    val changed = file.change != ChangeKind.ADDED
    val facts =
        listOfNotNull("Changed".takeIf { changed }, kind.words, amount(file.size))
            .joinToString(" · ")
    val spoken =
        listOfNotNull(
                "Open ${name.text}",
                "changed".takeIf { changed },
                kind.words.inSentence(),
                amount(file.size),
                "from ${thread.text}".takeIf { thread.isNotEmpty() },
            )
            .joinToString()
    val open = LocalSessionFolder.current.openOf
    val press = {
        open?.invoke(ThreadFilePlace(file.thread, file.session, file.path))
        Unit
    }
    val colors = MaterialTheme.colorScheme
    Surface(
        press,
        Modifier.fillMaxWidth().testTag("made-file-${file.path}").clearAndSetSemantics {
            contentDescription = spoken
            role = Role.Button
            if (open != null)
                onClick {
                    press()
                    true
                }
        },
        enabled = open != null,
        shape = MaterialTheme.shapes.large,
        color = colors.surfaceContainer,
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                kind.icon,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = colors.onSurfaceVariant,
            )
            Column(Modifier.weight(1f)) {
                Text(
                    name,
                    color = colors.onSurface,
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                )
                Text(
                    remember(facts, thread, several) {
                        buildAnnotatedString {
                            append(facts)
                            if (several && thread.isNotEmpty()) {
                                append(" · ")
                                append(thread)
                            }
                        }
                    },
                    color = colors.onSurfaceVariant,
                    inlineContent = marks,
                    maxLines = lineLimit,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}
