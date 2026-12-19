package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** [named] is whether the reply's author or model differs from the reply before it. */
internal class ConversationRow(
    val item: TimelineItem,
    val markdown: MarkdownSource? = null,
    val key: String = item.id,
    val steps: List<ConversationRow> = emptyList(),
    val named: Boolean = true,
    val nested: Boolean = false,
)

internal fun conversationRows(
    items: List<TimelineItem>,
    previousKeys: Set<String> = emptySet(),
): List<ConversationRow> = buildList {
    var index = 0
    var before: ItemContent.Agent? = null
    while (index < items.size) {
        val item = items[index++]
        when (val body = item.content) {
            is ItemContent.Agent -> {
                val start = index - 1
                while (index < items.size) {
                    val next = items[index].content as? ItemContent.Agent ?: break
                    if (next.author != body.author || next.model != body.model) break
                    index++
                }
                val parts = items.subList(start, index)
                val anchor = parts.firstOrNull { it.id in previousKeys } ?: item
                val text =
                    if (parts.size == 1) body.text
                    else parts.joinToString("") { (it.content as ItemContent.Agent).text }
                add(
                    ConversationRow(
                        anchor,
                        MarkdownSource(
                            anchor.id,
                            parts.map { it.id to it.rev },
                            text,
                            (parts.last().content as ItemContent.Agent).streaming,
                        ),
                        named = before?.author != body.author || before.model != body.model,
                    )
                )
                before = body
            }
            is ItemContent.Notice ->
                add(
                    ConversationRow(
                        item,
                        MarkdownSource(item.id, listOf(item.id to item.rev), body.text, false),
                    )
                )
            else -> add(ConversationRow(item))
        }
    }
}

@Composable
internal fun ConversationItem(
    row: ConversationRow,
    agent: String,
    cache: MarkdownCache,
    openPage: (ItemContent.Page) -> Unit = {},
    open: Boolean = false,
    toggle: () -> Unit = {},
    reveal: State<Float>? = null,
    onParsed: () -> Unit = {},
) {
    val item = row.item
    if (row.steps.isNotEmpty()) {
        val line = remember(row) { stepsLine(row.steps) }
        DisclosureRow(line.name, LineIcons.wrench, line, open, "steps", toggle)
        return
    }
    val step = item.content is ItemContent.ToolRun || item.content is ItemContent.Thinking
    Column(
        Modifier.fillMaxWidth()
            .heightIn(min = 49.dp)
            .testTag("item-${item.id}")
            .reveal(reveal)
            .padding(vertical = if (step) 0.dp else 8.dp)
            .padding(start = if (row.nested) 28.dp else 0.dp)
    ) {
        when (val content = item.content) {
            is ItemContent.User -> UserText(content)
            is ItemContent.Page -> PageCard(content, agent, item.time, openPage)
            is ItemContent.Agent -> {
                val source = checkNotNull(row.markdown)
                Copyable(source.text, markdown = true) {
                    Column {
                        if (row.named) {
                            val name = "${content.author}: ${content.model.orEmpty()}".trimEnd()
                            Text(
                                listOfNotNull(content.author, content.model).joinToString(" · "),
                                Modifier.padding(bottom = 4.dp).semantics {
                                    contentDescription = name
                                },
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.labelMedium,
                            )
                        }
                        Markdown(source, cache, onParsed)
                    }
                }
            }
            is ItemContent.Notice ->
                Surface(
                    Modifier.fillMaxWidth(),
                    MaterialTheme.shapes.medium,
                    MaterialTheme.colorScheme.surfaceContainer,
                ) {
                    Column(Modifier.padding(12.dp), Arrangement.spacedBy(6.dp)) {
                        Mark(LineIcons.info, "Message from $agent")
                        Markdown(checkNotNull(row.markdown), cache, onParsed)
                    }
                }
            is ItemContent.Thinking -> {
                val label = if (content.streaming) "Thinking…" else "Thinking"
                Disclosure(
                    label,
                    LineIcons.lightbulb,
                    ToolLine(label, "", ""),
                    content.text.isNotEmpty(),
                ) {
                    Text(content.text, color = LocalWhalesharkColors.current[ColorTokens.textMuted])
                }
            }
            is ItemContent.Compaction -> CompactionRecord(content)
            is ItemContent.ToolRun -> ToolRecord(content, onParsed)
            is ItemContent.TurnEnd -> {
                val words =
                    content.outcome.name.lowercase().replaceFirstChar(Char::uppercase) +
                        (content.error?.let { "\n$it" } ?: "")
                val failed = content.outcome == TurnOutcome.FAILED
                Mark(
                    if (failed) LineIcons.circleAlert else LineIcons.square,
                    words,
                    if (failed) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            is ItemContent.Request -> RequestRecord(content)
            is ItemContent.AgentSwitch -> Mark(LineIcons.refreshCw, content.words())
            ItemContent.Unknown -> {
                Mark(LineIcons.circleAlert, "This item needs a newer version of the app.")
            }
        }
    }
}

/** A short fact in the conversation, read out as it is written. */
@Composable
internal fun Mark(
    icon: ImageVector,
    words: String,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    hidden: Boolean = true,
) {
    val text =
        remember(words, hidden) { if (hidden) revealHidden(words) else AnnotatedString(words) }
    Row(Modifier.padding(vertical = 4.dp), Arrangement.spacedBy(10.dp)) {
        Icon(icon, contentDescription = null, Modifier.size(18.dp), tint = color)
        Text(
            text,
            Modifier.semantics { contentDescription = text.text },
            color = color,
            inlineContent = marks,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
private fun PageCard(
    page: ItemContent.Page,
    agent: String,
    time: Long,
    open: (ItemContent.Page) -> Unit,
) {
    val name = "Open page ${revealHidden(page.title).text}"
    Surface(
        Modifier.fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .then(
                if (page.removed) Modifier
                else
                    Modifier.clickable(role = Role.Button) { open(page) }
                        .testTag("open-page-${page.page}")
                        .semantics { contentDescription = name }
            ),
        MaterialTheme.shapes.medium,
        MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Row(
            Modifier.padding(16.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.file, contentDescription = null, Modifier.size(24.dp))
            Column(Modifier.weight(1f)) {
                val label = "Page from $agent"
                ProvideTextStyle(MaterialTheme.typography.titleMedium) { Revealed(page.title) }
                val at =
                    android.text.format.DateFormat.getTimeFormat(LocalContext.current)
                        .format(java.util.Date(time))
                Text(
                    "$label · $at",
                    Modifier.semantics { contentDescription = label },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (page.removed) Text(PAGE_REMOVED, style = MaterialTheme.typography.bodyMedium)
            }
            if (!page.removed)
                Icon(
                    LineIcons.chevronRight,
                    contentDescription = null,
                    Modifier.size(20.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
        }
    }
}

internal fun ItemContent.User.watchAuthor(): String? {
    if (automatic != "watch") return null
    val id = automaticId
    return if (
        id != null &&
            id.length <= 10 &&
            id.toIntOrNull()?.let { it > 0 && it.toString() == id } == true
    )
        "From watching #$id"
    else "From watching a pull request"
}

@Composable
internal fun UserText(message: ItemContent.User) {
    val author = message.watchAuthor()
    val text =
        if (author == null) message.text
        else remember(message.text) { revealHidden(message.text.forgePlain()).text }
    val label =
        remember(message) {
            buildList {
                    if (text.isNotEmpty()) add(text)
                    message.attachments.forEach { add(revealHidden(it.description()).text) }
                }
                .joinToString("\n", prefix = "${author ?: "You"}: ")
        }
    var expanded by rememberSaveable { mutableStateOf(false) }
    var overflow by remember { mutableStateOf(false) }
    @Composable
    fun Body() {
        Column(
            Modifier.background(
                    MaterialTheme.colorScheme.secondaryContainer,
                    RoundedCornerShape(20.dp, 20.dp, 6.dp, 20.dp),
                )
                .padding(horizontal = 14.dp, vertical = 10.dp)
        ) {
            if (author != null)
                Text(
                    author,
                    Modifier.testTag("wake-author-${message.automaticId}").clearAndSetSemantics {},
                    style = MaterialTheme.typography.labelLarge,
                )
            for ((index, file) in message.attachments.withIndex()) {
                Box(
                    Modifier.clearAndSetSemantics {
                        if (index == 0 && text.isEmpty()) contentDescription = label
                    }
                ) {
                    Revealed(file.description())
                }
            }
            if (text.isNotEmpty() || message.attachments.isEmpty())
                Text(
                    text,
                    Modifier.semantics { contentDescription = label },
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                    maxLines = if (expanded) Int.MAX_VALUE else 12,
                    overflow = TextOverflow.Ellipsis,
                    onTextLayout = {
                        overflow = it.hasVisualOverflow || it.isLineEllipsized(it.lineCount - 1)
                    },
                )
            if (!expanded && overflow) Action("Show more", "show-more") { expanded = true }
        }
    }
    Box(Modifier.fillMaxWidth().padding(start = 48.dp), Alignment.CenterEnd) {
        if (text.isEmpty()) Body() else Copyable(message.text) { Body() }
    }
}

internal val disclosureMotion = tween<Float>(160)

private fun Modifier.reveal(progress: State<Float>?): Modifier =
    if (progress == null) this
    else
        graphicsLayer {
            compositingStrategy = CompositingStrategy.ModulateAlpha
            alpha = 0.5f + 0.5f * progress.value
            translationY = -3.dp.toPx() * (1f - progress.value)
        }

@Composable
internal fun Disclosure(
    label: String,
    icon: ImageVector,
    line: ToolLine,
    hasDetails: Boolean = true,
    detail: @Composable () -> Unit,
) {
    var expanded by rememberSaveable(hasDetails) { mutableStateOf(false) }
    DisclosureRow(
        label,
        icon,
        line,
        expanded && hasDetails,
        "disclosure",
        if (hasDetails) ({ expanded = !expanded }) else null,
        detail,
    )
}

@Composable
private fun DisclosureRow(
    label: String,
    icon: ImageVector,
    line: ToolLine,
    expanded: Boolean,
    tag: String,
    toggle: (() -> Unit)?,
    detail: (@Composable () -> Unit)? = null,
) {
    val name = remember(label) { revealHidden(label).text }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val target = if (expanded) 1f else 0f
    val progress =
        if (toggle != null && ValueAnimator.areAnimatorsEnabled())
            animateFloatAsState(target, disclosureMotion, label = "Disclosure")
        else null
    val action =
        if (toggle == null) Modifier
        else
            Modifier.clip(MaterialTheme.shapes.small)
                .testTag(tag)
                .clickable(role = Role.Button, onClick = toggle)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 49.dp).then(action).semantics(
            mergeDescendants = true
        ) {
            contentDescription = name
            if (toggle != null) stateDescription = if (expanded) "Expanded" else "Collapsed"
        },
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        val error = LocalWhalesharkColors.current[ColorTokens.statusError]
        if (line.status == "running") RunningMark()
        else
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(18.dp),
                tint = if (line.problem) error else muted,
            )
        Text(
            remember(line.title) { revealHidden(line.title) },
            Modifier.weight(1f),
            color = muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            inlineContent = marks,
            style = MaterialTheme.typography.bodyMedium,
        )
        val end =
            listOf(
                    line.status
                        .takeUnless { it == "running" || it == "done" }
                        .orEmpty()
                        .replaceFirstChar(Char::uppercase),
                    line.end,
                )
                .filter(String::isNotEmpty)
                .joinToString(" · ")
        if (end.isNotEmpty())
            Text(
                end,
                color = if (line.problem) error else muted,
                style = MaterialTheme.typography.labelMedium,
            )
        if (toggle != null)
            Icon(
                LineIcons.chevronRight,
                contentDescription = null,
                Modifier.size(16.dp).graphicsLayer {
                    rotationZ = 90f * (progress?.value ?: target)
                },
                tint = muted,
            )
    }
    if (expanded && detail != null)
        Surface(
            Modifier.fillMaxWidth().padding(bottom = 8.dp).reveal(progress),
            MaterialTheme.shapes.medium,
            MaterialTheme.colorScheme.surfaceContainer,
        ) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                Column(Modifier.padding(12.dp), Arrangement.spacedBy(6.dp)) { detail() }
            }
        }
}

@Composable
private fun ToolRecord(run: ItemContent.ToolRun, onParsed: () -> Unit) {
    val line = remember(run) { run.line() }
    val tool = run.tool
    val hasDetails =
        tool !is Tool.Other ||
            !tool.input.isNullOrEmpty() ||
            !tool.output.output.isNullOrEmpty() ||
            tool.output.outputTruncated
    Disclosure(line.name, tool.icon, line, hasDetails) {
        when (tool) {
            is Tool.Edit -> ConversationDiff(tool)
            is Tool.Read -> Revealed(tool.subject())
            is Tool.Command -> {
                Monospace(tool.command)
                tool.exitCode?.takeIf { it != 0L }?.let { Text("Exit $it") }
                Output(tool.output, onParsed)
            }
            is Tool.Search -> {
                Revealed(tool.subject())
                Output(tool.output, onParsed)
            }
            is Tool.Fetch -> {
                Revealed(tool.url)
                Output(tool.output, onParsed)
            }
            is Tool.Other -> {
                tool.input?.takeIf { it.isNotEmpty() }?.let { Monospace(it) }
                Output(tool.output, onParsed)
            }
        }
    }
}

@Composable
private fun Output(output: ToolOutput, onParsed: () -> Unit) {
    val afterParsing by rememberUpdatedState(onParsed)
    val hadOutputOnOpen = remember { !output.output.isNullOrEmpty() }
    if (output.outputTruncated) Text("Output cut by the server")
    val raw = output.output?.takeIf { it.isNotEmpty() } ?: return
    val lines by
        produceState<OutputLines?>(null, raw) {
            val update = !hadOutputOnOpen || value != null
            value = withContext(Dispatchers.Default) { cleanOutput(raw) }
            if (update) afterParsing()
        }
    lines?.let {
        if (it.hidden > 0) Text("${it.hidden} earlier lines not shown")
        Copyable(raw) { Monospace(it.text) }
    }
}

@Composable
internal fun RequestSubject(subject: ApprovalSubject) {
    when (subject) {
        is ApprovalSubject.Command -> Wrapped(subject.command)
        is Tool.Edit -> ConversationDiff(subject)
        is ApprovalSubject.ToolCall -> {
            Revealed(subject.name)
            subject.input?.let { Wrapped(it) }
        }
    }
}

internal fun RequestDetails.heading() =
    when (this) {
        is RequestDetails.Secret -> label
        is RequestDetails.Approval -> title
        is RequestDetails.Trust -> "Trust $folder?"
        is RequestDetails.Questions -> "The agent asked"
    }

internal fun ItemContent.Request.words(): String {
    val result =
        when (outcome) {
            RequestOutcome.CANCELLED -> "Cancelled"
            RequestOutcome.OPEN -> "Waiting for you"
            RequestOutcome.DISMISSED ->
                if (details is RequestDetails.Secret) "Declined" else "Dismissed"
            RequestOutcome.ANSWERED ->
                when (details) {
                    is RequestDetails.Approval ->
                        checkNotNull(choice).let {
                            (if (it.allows) "Allowed: " else "Denied: ") + it.label
                        }
                    is RequestDetails.Trust -> if (trusted == true) "Trusted" else "Not trusted"
                    is RequestDetails.Secret -> "Provided"
                    is RequestDetails.Questions -> null
                }
        }
    return buildList {
            add(details.heading())
            val questions = details as? RequestDetails.Questions
            questions?.questions?.forEachIndexed { i, question ->
                add(question.text)
                answers?.get(i)?.let { answer ->
                    addAll(answer.chosen)
                    answer.written?.let { add(it) }
                }
            }
            result?.let { add(it) }
        }
        .joinToString("\n")
}

@Composable
private fun RequestRecord(record: ItemContent.Request) {
    val words = record.words()
    val details = record.details
    val icon =
        when {
            details is RequestDetails.Secret -> LineIcons.keyRound
            details is RequestDetails.Questions -> LineIcons.messagesSquare
            record.outcome == RequestOutcome.OPEN -> LineIcons.shieldQuestion
            record.choice?.allows == true || record.trusted == true -> LineIcons.shieldCheck
            else -> LineIcons.shieldOff
        }
    if (details is RequestDetails.Approval) {
        val result = words.substringAfter('\n').substringBefore(':')
        Disclosure(words, icon, ToolLine(details.heading(), "", result)) {
            RequestSubject(details.subject)
        }
    } else if (details is RequestDetails.Questions) Mark(icon, words, hidden = false)
    else Mark(icon, words)
}

internal fun ItemContent.AgentSwitch.words(): String {
    val same = from.name.oneLine() == to.name.oneLine()
    fun name(agent: SwitchedAgent) = agent.name.oneLine() + if (same) " (${agent.id})" else ""
    val left = if (leftOut > 0) ", $leftOut earlier entries left out of the handover" else ""
    return "Switched from ${name(from)} to ${name(to)}$left"
}
