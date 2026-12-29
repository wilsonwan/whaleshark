package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** What leads from a line about a thread to what it belongs to. */
internal enum class ThreadLead {
    /** The sentence above it. */
    UP,
    /** The sentence below it. */
    DOWN,
    /** Nothing: a speech bubble says that it is a thread. */
    ALONE,
    /** Nothing, which leaves its room empty. */
    NONE,
}

private val leadWidth = 20.dp
private val lineGap = 8.dp
private val lineSign = 16.dp

private const val MOST_LINES = 4

/** Whether no line below the sentence is folded away. */
internal val ConversationRow.showsAllLines
    get() =
        opened ||
            (if (part == RowPart.ITEM && threads != null) threadLines() else lines).size <=
                MOST_LINES

/** What a screen reader hears for a line, such as "Started the thread Pair a phone, working". */
internal fun ThreadFace.heard(act: String): String {
    val name = revealHidden(title.oneLine()).text
    val what =
        when (act) {
            STARTED -> "Started the thread $name"
            SENT -> "Wrote to the thread $name"
            MOVED_ACT -> "Moved into the project: $name"
            LEFT_ACT -> "Left the project: $name"
            REPORTED -> "News from the thread $name"
            else -> "Thread $name"
        }
    val where = place?.let { revealHidden(it).text }
    return listOfNotNull(what, if (stopped) "stopped" else state?.words, where).joinToString()
}

private val ThreadState.words
    get() = if (this == ThreadState.QUEUED) STARTS_LATER.lowercase() else group.title.lowercase()

@Composable
internal fun rememberFace(threads: ChatThreads, thread: ThreadMention): ThreadFace {
    DisposableEffect(threads, thread.id) {
        val hide = threads.show(thread.id)
        onDispose(hide)
    }
    val face by remember(threads, thread) { threads.face(thread) }
    return face
}

/** The name of a thread with the sign of how it stands now. A press opens it. */
@Composable
internal fun ThreadLineRow(
    line: ThreadLine,
    threads: ChatThreads,
    lead: ThreadLead,
    modifier: Modifier = Modifier,
    tag: String = "thread-line-${line.thread.id}",
) {
    val face = rememberFace(threads, line.thread)
    val session = face.session
    val label = remember(face, line.act) { face.heard(line.act) }
    Row(
        modifier
            .clip(MaterialTheme.shapes.small)
            .then(
                if (session == null && !face.hasMenu) Modifier
                else
                    Modifier.combinedClickable(
                        role = Role.Button,
                        onLongClickLabel = OPEN_THREAD_MENU.takeIf { face.hasMenu },
                        onLongClick = { if (face.hasMenu) threads.menu.open(line.thread.id) },
                        hapticFeedbackEnabled = face.hasMenu,
                        onClick = {
                            if (session != null) threads.open(session)
                            else threads.menu.open(line.thread.id)
                        },
                    )
            )
            .testTag(tag)
            .clearAndSetSemantics { contentDescription = label }
            .heightIn(min = touchTarget)
            .height(IntrinsicSize.Min),
        Arrangement.spacedBy(lineGap),
        Alignment.CenterVertically,
    ) {
        Lead(lead)
        val quiet = MaterialTheme.colorScheme.onSurfaceVariant
        val waits = face.state == ThreadState.WAITING
        Text(
            remember(face.title) { revealHidden(face.title.oneLine()) },
            Modifier.weight(1f, fill = false),
            color = if (waits) MaterialTheme.colorScheme.onSurface else quiet,
            inlineContent = marks,
            maxLines = rowLines(),
            overflow = TextOverflow.Ellipsis,
            style = quietText,
        )
        if (face.place != null)
            Text(
                remember(face.place) { revealHidden(face.place) },
                Modifier.weight(1f, fill = false),
                color = quiet,
                inlineContent = marks,
                maxLines = rowLines(),
                overflow = TextOverflow.Ellipsis,
                style = quietText,
            )
        if (face.stopped) Text("Stopped", color = quiet, maxLines = 1, style = quietText)
        if (face.state != null)
            ThreadSign(
                face.state,
                threads.still,
                Modifier.testTag("thread-sign-${line.thread.id}"),
                lineSign,
            )
    }
}

/** The name of a session that belongs to no thread and waits, like the line of a thread. */
@Composable
internal fun SessionLineRow(id: String, title: String, open: () -> Unit) {
    val name = remember(title) { revealHidden(title.oneLine()) }
    Row(
        Modifier.clip(MaterialTheme.shapes.small)
            .clickable(role = Role.Button, onClick = open)
            .testTag("session-line-$id")
            .clearAndSetSemantics {
                contentDescription = "Session ${name.text}, ${ThreadState.WAITING.words}"
            }
            .heightIn(min = touchTarget)
            .height(IntrinsicSize.Min),
        Arrangement.spacedBy(lineGap),
        Alignment.CenterVertically,
    ) {
        Lead(ThreadLead.ALONE)
        Text(
            name,
            Modifier.weight(1f, fill = false),
            inlineContent = marks,
            maxLines = rowLines(),
            overflow = TextOverflow.Ellipsis,
            style = quietText,
        )
        ThreadSign(ThreadState.WAITING, still = true, Modifier, lineSign)
    }
}

@Composable
private fun Lead(lead: ThreadLead) {
    if (lead == ThreadLead.NONE) return Spacer(Modifier.width(leadWidth))
    val color = MaterialTheme.colorScheme.outline
    if (lead == ThreadLead.ALONE)
        return Box(Modifier.width(leadWidth), Alignment.Center) {
            Icon(
                LineIcons.messageSquare,
                contentDescription = null,
                Modifier.size(lineSign),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    val mirrored = LocalLayoutDirection.current == LayoutDirection.Rtl
    Canvas(Modifier.width(leadWidth).fillMaxHeight()) {
        val start = 6.dp.toPx()
        val round = 8.dp.toPx()
        val down = lead == ThreadLead.DOWN
        fun x(at: Float) = if (mirrored) size.width - at else at
        fun y(at: Float) = if (down) size.height - at else at
        val middle = size.height / 2
        drawPath(
            Path().apply {
                moveTo(x(start), y(0f))
                lineTo(x(start), y(middle - round))
                quadraticTo(x(start), y(middle), x(start + round), y(middle))
                lineTo(x(size.width), y(middle))
            },
            color,
            style = Stroke(1.5.dp.toPx()),
        )
    }
}

/** The threads that a sentence, or a line that stands [alone], names. */
@Composable
private fun ThreadLines(
    lines: List<ThreadLine>,
    threads: ChatThreads,
    opened: Boolean,
    alone: Boolean,
    toggle: () -> Unit,
) {
    val lead = if (alone) ThreadLead.ALONE else ThreadLead.UP
    val folds = lines.size > MOST_LINES && !opened
    val shown = if (folds) lines.take(MOST_LINES - 1) else lines
    Column(Modifier.testTag("thread-lines")) {
        for (line in shown) key(line.thread.id) {
            ThreadLineRow(line, threads, lead)
        }
        if (folds) {
            val words = "and ${lines.size - shown.size} more"
            FoldedLine(words, "more-threads", ThreadLead.NONE, null, toggle)
        }
    }
}

/** The threads that were started where the sentence of the [row] announced them. */
@Composable
internal fun ThreadsBelow(row: ConversationRow, threads: ChatThreads, toggle: () -> Unit) {
    ThreadLines(row.lines, threads, row.opened, alone = false, toggle)
    if (row.startedAfter != null) FirstThreadsHint(threads, row.startedAfter)
}

/** The threads of an item that no sentence of its turn belongs to. */
@Composable
internal fun ThreadsAlone(row: ConversationRow, threads: ChatThreads, toggle: () -> Unit) =
    Column(Modifier.testTag("item-${row.item.id}")) {
        ThreadLines(
            remember(row.item) { row.threadLines() },
            threads,
            row.opened,
            alone = true,
            toggle,
        )
        if (row.startedAfter != null) FirstThreadsHint(threads, row.startedAfter)
    }

/** A line that opens what stands behind it. [opened] is null for one that is gone once pressed. */
@Composable
private fun FoldedLine(
    words: String,
    tag: String,
    lead: ThreadLead,
    opened: Boolean?,
    toggle: () -> Unit,
) =
    Row(
        Modifier.clip(MaterialTheme.shapes.small)
            .clickable(role = Role.Button, onClick = toggle)
            .testTag(tag)
            .semantics(mergeDescendants = true) {
                if (opened != null) stateDescription = opened.words
            }
            .heightIn(min = touchTarget)
            .height(IntrinsicSize.Min),
        Arrangement.spacedBy(lineGap),
        Alignment.CenterVertically,
    ) {
        Lead(lead)
        Text(
            words,
            Modifier.weight(1f, fill = false),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = lineLimit,
            overflow = TextOverflow.Ellipsis,
            style = quietText,
        )
        if (opened != null) Arrow(opened)
    }

/** Such as "3 threads". One message can only name so many, and then there may be more. */
internal fun ConversationRow.threadsNamed(): String {
    val more = steps.any { item ->
        val news = (item.content as? ItemContent.User)?.news
        news != null && news.threads.size >= MissionLimits.THREAD_MENTIONS
    }
    return threadsCounted(lines.size, more)
}

/**
 * What the coordinator was told, up to its next words. It names the threads and opens to the
 * reports.
 */
@Composable
internal fun NewsLine(row: ConversationRow, toggle: () -> Unit) {
    val threads = LocalChatThreads.current
    val told = remember(row.steps) { row.newsTogether() }
    if (threads == null || row.lines.isEmpty())
        return QuietLine(told?.words().orEmpty(), "news", hidden = false, open = toggle)
    if (row.leads) return LeadingLine(row, threads, "news", toggle)
    val about = remember(row.lines, row.steps) { row.threadsNamed() }
    Column {
        QuietLine(
            told?.words(about).orEmpty(),
            "news",
            hidden = false,
            opened = row.opened,
            open = toggle,
        )
        if (row.opened && row.lines.size > 1) OpenedThreads(row, threads)
    }
}

/** The threads that the coordinator wrote to about the sentence below. */
@Composable
internal fun SentLine(row: ConversationRow, toggle: () -> Unit) {
    val threads = LocalChatThreads.current ?: return
    LeadingLine(row, threads, "wrote", toggle)
}

@Composable
private fun LeadingLine(
    row: ConversationRow,
    threads: ChatThreads,
    tag: String,
    toggle: () -> Unit,
) {
    val lead = if (row.opened) ThreadLead.NONE else ThreadLead.DOWN
    val one = row.lines.singleOrNull()
    if (one == null) {
        val words = remember(row.lines, row.steps) { row.threadsNamed() }
        Column {
            FoldedLine(words, tag, lead, row.opened, toggle)
            if (row.opened) OpenedThreads(row, threads)
        }
        return
    }
    Row(Modifier.testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f, fill = false)) { ThreadLineRow(one, threads, lead) }
        if (row.part == RowPart.NEWS)
            Box(
                Modifier.size(touchTarget)
                    .clip(MaterialTheme.shapes.small)
                    .clickable(role = Role.Button, onClick = toggle)
                    .testTag("what-was-reported")
                    .semantics {
                        contentDescription = "What was reported"
                        stateDescription = row.opened.words
                    },
                Alignment.Center,
            ) {
                Arrow(row.opened)
            }
    }
}

@Composable
private fun OpenedThreads(row: ConversationRow, threads: ChatThreads) =
    Column(Modifier.padding(start = 12.dp).testTag("opened-threads")) {
        for (line in row.lines) key(line.thread.id) {
            ThreadLineRow(line, threads, ThreadLead.ALONE)
        }
    }

/** Says once, under the first threads of a project, that nobody has to wait for them. */
@Composable
private fun FirstThreadsHint(threads: ChatThreads, startedAfter: Long) {
    val first by remember(threads, startedAfter) { threads.areFirst(startedAfter) }
    if (!first) return
    Text(
        "Threads work on their own. You can go on writing here.",
        Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("first-threads"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = quietText,
    )
}
