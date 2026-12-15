package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class ConversationRow(val item: TimelineItem, val markdown: MarkdownSource? = null)

internal fun conversationRows(
    items: List<TimelineItem>,
    previousKeys: Set<String> = emptySet(),
): List<ConversationRow> = buildList {
    var index = 0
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
                    )
                )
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
    onParsed: () -> Unit = {},
) {
    val item = row.item
    Column(
        Modifier.fillMaxWidth()
            .heightIn(min = 49.dp)
            .testTag("item-${item.id}")
            .padding(vertical = 6.dp)
    ) {
        when (val content = item.content) {
            is ItemContent.User -> UserText(content)
            is ItemContent.Page -> PageCard(content, agent, item.time, openPage)
            is ItemContent.Agent -> {
                val source = checkNotNull(row.markdown)
                Copyable(source.text, markdown = true) {
                    Column {
                        val name = "${content.author}: ${content.model.orEmpty()}".trimEnd()
                        Text(
                            name,
                            Modifier.semantics { contentDescription = name },
                            style = MaterialTheme.typography.labelLarge,
                        )
                        Markdown(source, cache, onParsed)
                    }
                }
            }
            is ItemContent.Notice ->
                Column(
                    Modifier.fillMaxWidth()
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .padding(10.dp)
                ) {
                    val label = "Message from $agent"
                    Text(
                        "ⓘ $label",
                        Modifier.clearAndSetSemantics { contentDescription = label },
                        style = MaterialTheme.typography.labelLarge,
                    )
                    Markdown(checkNotNull(row.markdown), cache, onParsed)
                }
            is ItemContent.Thinking -> {
                val label = if (content.streaming) "Thinking…" else "Thinking"
                Disclosure(label) {
                    Text(content.text, color = LocalWhalesharkColors.current[ColorTokens.textMuted])
                }
            }
            is ItemContent.Compaction -> CompactionRecord(content)
            is ItemContent.ToolRun -> ToolRecord(content, onParsed)
            is ItemContent.TurnEnd -> {
                val words =
                    content.outcome.name.lowercase().replaceFirstChar(Char::uppercase) +
                        (content.error?.let { "\n$it" } ?: "")
                Text(words, Modifier.semantics { contentDescription = words })
            }
            is ItemContent.Request -> RequestRecord(content)
            ItemContent.Unknown -> {
                val words = "This item needs a newer version of the app."
                Text(words, Modifier.semantics { contentDescription = words })
            }
        }
    }
}

@Composable
private fun PageCard(
    page: ItemContent.Page,
    agent: String,
    time: Long,
    open: (ItemContent.Page) -> Unit,
) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp)) {
            val label = "Page from $agent"
            Text(
                label,
                Modifier.semantics { contentDescription = label },
                style = MaterialTheme.typography.labelLarge,
            )
            ProvideTextStyle(MaterialTheme.typography.titleMedium) { Revealed(page.title) }
            Text(
                android.text.format.DateFormat.getTimeFormat(LocalContext.current)
                    .format(java.util.Date(time)),
                style = MaterialTheme.typography.labelMedium,
                color = LocalWhalesharkColors.current[ColorTokens.textMuted],
            )
            if (page.removed) Text(PAGE_REMOVED)
            else {
                val name = "Open page ${revealHidden(page.title).text}"
                TextButton(
                    onClick = { open(page) },
                    modifier =
                        Modifier.testTag("open-page-${page.page}").semantics {
                            contentDescription = name
                        },
                ) {
                    Text("Open")
                }
            }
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
private fun UserText(message: ItemContent.User) {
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
        Column(Modifier.background(MaterialTheme.colorScheme.secondaryContainer).padding(10.dp)) {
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
    if (text.isEmpty()) Body() else Copyable(message.text) { Body() }
}

@Composable
internal fun Disclosure(label: String, line: ToolLine? = null, detail: @Composable () -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val name = remember(label) { revealHidden(label).text }
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .testTag("disclosure")
            .clickable(role = Role.Button) { expanded = !expanded }
            .semantics {
                contentDescription = name
                stateDescription = if (expanded) "Expanded" else "Collapsed"
            },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            if (expanded) LineIcons.chevronDown else LineIcons.chevronRight,
            contentDescription = null,
            Modifier.size(20.dp).padding(end = 4.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (line == null) Revealed(label)
        else {
            Text(
                remember(line.title) { revealHidden(line.title) },
                Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                inlineContent = marks,
            )
            if (line.status == "running") {
                if (line.end.isNotEmpty())
                    Text(line.end, style = MaterialTheme.typography.labelMedium)
                CircularProgressIndicator(Modifier.size(18.dp))
            } else
                Text(
                    listOf(line.status.replaceFirstChar(Char::uppercase), line.end)
                        .filter(String::isNotEmpty)
                        .joinToString(" · "),
                    color =
                        if (line.status == "failed")
                            LocalWhalesharkColors.current[ColorTokens.statusError]
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.labelMedium,
                )
        }
    }
    if (expanded) detail()
}

@Composable
private fun ToolRecord(run: ItemContent.ToolRun, onParsed: () -> Unit) {
    val line = remember(run) { run.line() }
    Disclosure(line.name, line) {
        when (val tool = run.tool) {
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
                tool.input?.let { Monospace(it) }
                Output(tool.output, onParsed)
            }
        }
    }
}

@Composable
private fun Output(output: ToolOutput, onParsed: () -> Unit) {
    val afterParsing by rememberUpdatedState(onParsed)
    if (output.outputTruncated) Text("Output cut by the server")
    val raw = output.output ?: return
    val lines by
        produceState<OutputLines?>(null, raw) {
            value = withContext(Dispatchers.Default) { cleanOutput(raw) }
            afterParsing()
        }
    lines?.let {
        if (it.hidden > 0) Text("${it.hidden} earlier lines not shown")
        Copyable(raw) { Monospace(it.text) }
    }
}

@Composable
internal fun RequestSubject(subject: ApprovalSubject) {
    when (subject) {
        is ApprovalSubject.Command -> Monospace(subject.command)
        is Tool.Edit -> ConversationDiff(subject)
        is ApprovalSubject.ToolCall -> {
            Revealed(subject.name)
            subject.input?.let { Monospace(it) }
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
    when (val details = record.details) {
        is RequestDetails.Approval ->
            Disclosure(words) {
                RequestSubject(details.subject)
            }
        is RequestDetails.Secret,
        is RequestDetails.Trust -> {
            val text = remember(words) { revealHidden(words) }
            Text(text, Modifier.semantics { contentDescription = text.text }, inlineContent = marks)
        }
        is RequestDetails.Questions ->
            Text(words, Modifier.semantics { contentDescription = words })
    }
}
