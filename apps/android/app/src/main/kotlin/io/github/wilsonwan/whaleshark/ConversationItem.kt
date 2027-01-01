package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal val messagePadding = 8.dp

@Composable
internal fun ConversationItem(
    row: ConversationRow,
    agent: String,
    cache: MarkdownCache,
    visuals: Visuals? = null,
    keep: (Float) -> Unit = {},
    open: (String) -> Unit = {},
    own: ForgeRepository? = null,
    openPull: (PullLink) -> Unit = {},
    subagents: SubagentLinks = SubagentLinks(),
    actions: @Composable () -> Unit = {},
    failed: @Composable (ItemContent.TurnEnd) -> Unit = { FailedTurn(it) },
    speech: Speech? = null,
    lastAnswer: Boolean = false,
    quickReply: QuickReply? = null,
    keepApp: (Float, Float) -> Unit = { _, _ -> },
    onParsed: () -> Unit = {},
) {
    val item = row.item
    when (row.part) {
        RowPart.STEPS -> {
            if (row.stepMode == ReaderMode.MINIMAL) return TurnSteps(row) { open(row.key) }
            Column {
                if (row.stepMode == ReaderMode.FULL)
                    StepRecord(item, item.id in row.waiting, onParsed)
                else StepsLine(row.steps, row.waiting) { open(row.key) }
                val tool = item.content.appTool
                if (tool != null && visuals != null)
                    key(visuals, tool.app) { McpApp(visuals, tool, keepApp) }
            }
            return
        }
        RowPart.TOGETHER -> return FilesLine(row.steps) { open(row.key) }
        RowPart.SUBAGENTS -> return SubagentsLine(row.steps, subagents)
        RowPart.CHANGES -> return ChangesLine(row.steps) { open(row.key) }
        RowPart.LINKS -> return LinksCard(row.pulls, own, openPull)
        RowPart.DAY -> {
            val zone = remember { ZoneId.systemDefault() }
            return DayLine(item.day(zone), zone)
        }
        RowPart.TIME -> return TimeLine(item.time)
        RowPart.NEW -> return NewLine()
        RowPart.MODEL -> return ModelLine(row.words)
        RowPart.NEWS -> return NewsLine(row) { open(row.key) }
        RowPart.THREADS -> return SentLine(row) { open(row.key) }
        RowPart.REPORTS ->
            return QuietLine(row.words, row.key, hidden = false, opened = row.opened) {
                open(row.key)
            }
        RowPart.EARLIER ->
            return QuietLine(row.words, FOLDED_DAYS, hidden = false) { open(row.key) }
        RowPart.CARD,
        RowPart.SUGGESTED -> return
        RowPart.MADE -> return ThreadFiles(row) { open(row.key) }
        RowPart.FAILED -> return FailedLine(row.words) { open(row.key) }
        RowPart.ITEM -> {
            val tool = item.content.appTool
            if (tool != null) {
                if (visuals != null) key(visuals, tool.app) { McpApp(visuals, tool, keepApp) }
                return
            }
            val told = item.content as? ItemContent.User
            if (told?.news != null) return NewsText(told.text)
            if (told != null && row.words.isNotEmpty())
                return ToldLine(row, told, subagents) { open(row.key) }
            val threads = LocalChatThreads.current
            if (threads != null && row.threads != null)
                return ThreadsAlone(row, threads) { open(row.key) }
            (item.content as? ItemContent.Notice)?.rules?.let {
                return RulesLine(item.id, it)
            }
        }
    }
    Column(
        Modifier.fillMaxWidth()
            .heightIn(min = 49.dp)
            .testTag("item-${item.id}")
            .padding(vertical = if (item.content is ItemContent.Request) 0.dp else messagePadding)
    ) {
        when (val content = item.content) {
            is ItemContent.User -> {
                UserText(content, item.id, subagents)
                content.forwarded?.let { PassedOnLine(it.note) }
                if (quickReply != null)
                    Selectable(Modifier.align(Alignment.End)) { QuickReplyLine(quickReply) }
            }
            is ItemContent.Page -> VisualItem(content, visuals, keep)
            is ItemContent.Build -> BuildCard(content, item.time)
            is ItemContent.Proof -> ProofCard(content, item.id)
            is ItemContent.Threads -> ThreadsLine(content)
            is ItemContent.Agent ->
                Answer(checkNotNull(row.markdown), cache, speech, lastAnswer, onParsed) {
                    val threads = LocalChatThreads.current
                    if (threads != null && row.lines.isNotEmpty())
                        ThreadsBelow(row, threads) { open(row.key) }
                }
            is ItemContent.Notice if content.cacheCleanup != null ->
                CacheCleanupNotice(content.text, checkNotNull(content.cacheCleanup))
            is ItemContent.Notice if content.endsThread -> Mark(LineIcons.circleCheck, content.text)
            is ItemContent.Notice if content.tellsModel -> ModelLine(content.text)
            is ItemContent.Notice ->
                Surface(
                    Modifier.fillMaxWidth(),
                    MaterialTheme.shapes.large,
                    MaterialTheme.colorScheme.surfaceContainer,
                ) {
                    Column(Modifier.padding(16.dp), Arrangement.spacedBy(6.dp)) {
                        Mark(LineIcons.info, "Message from $agent")
                        CompositionLocalProvider(LocalWrapsCode provides true) {
                            Selectable { Markdown(checkNotNull(row.markdown), cache, onParsed) }
                        }
                    }
                }
            is ItemContent.Compaction -> CompactionRecord(content)
            is ItemContent.TurnEnd if content.canRepeat -> failed(content)
            is ItemContent.TurnEnd -> {
                val words =
                    when (content.stoppedBy) {
                        ItemContent.StoppedBy.PAUSE -> STOPPED_BY_PAUSE
                        ItemContent.StoppedBy.RESTART -> CUT_OFF_BY_RESTART
                        null ->
                            content.outcome.name.lowercase().replaceFirstChar(Char::uppercase) +
                                (content.error?.let { "\n$it" } ?: "")
                    }
                val failed = content.outcome == TurnOutcome.FAILED
                Mark(
                    if (failed) LineIcons.circleAlert else LineIcons.circleStop,
                    words,
                    if (failed) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                actions()
                content.signedOut?.words?.let { OwnWords(it) }
            }
            is ItemContent.Request -> RequestRecord(content) { open(row.key) }
            is ItemContent.AgentSwitch -> Mark(LineIcons.refreshCw, content.words())
            is ItemContent.SessionMove -> MoveLine(content)
            is ItemContent.ToolRun,
            is ItemContent.Subagent,
            is ItemContent.Thinking -> Unit
            is ItemContent.Proof,
            ItemContent.Unknown ->
                Mark(LineIcons.circleAlert, "This item needs a newer version of the app.")
        }
    }
}

@Composable
private fun Answer(
    source: MarkdownSource,
    cache: MarkdownCache,
    speech: Speech?,
    last: Boolean,
    onParsed: () -> Unit,
    below: @Composable () -> Unit,
) {
    val parsed = rememberMarkdown(source, cache, onParsed)
    val context = LocalContext.current
    val choose = LocalQuoteParts.current?.takeIf { parsed.blocks.hasParts() }
    val quote = remember(choose, parsed) { choose?.let { { it(parsed.blocks) } } }
    val reader = LocalReadAloud.current
    val active = speech?.on == true
    val skip = if (active) reader?.skipCode else reader?.settings?.choice?.skipCode
    val readable = speech?.from != null && !parsed.source.streaming
    val shown =
        remember(parsed, readable, skip) {
            if (!readable || skip == null) parsed
            else ParsedMarkdown(parsed.source, SpokenAnswer(parsed.blocks, skip).rendered)
        }
    val marked = if (active) reader?.player?.markedPart else null
    Selectable(
        remember(context, source.text, speech, quote) {
            Modifier.answerActions(context, source.text, speech, quote)
        },
        read = speech?.from,
    ) {
        CompositionLocalProvider(LocalReadingPart provides marked) {
            Markdown(shown, agent = !source.streaming)
        }
    }
    below()
    if (last && parsed.blocks.isNotEmpty() && !source.streaming)
        AnswerActions(source.text, speech, quote)
}

/** One step with what came out of it. */
@Composable
internal fun StepRecord(item: TimelineItem, waits: Boolean = false, onParsed: () -> Unit) {
    Column(Modifier.fillMaxWidth().testTag("item-${item.id}")) {
        when (val content = item.content) {
            is ItemContent.ToolRun -> ToolRecord(content, item.workingSince, waits, onParsed)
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
            else -> Unit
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
    Row(Modifier.padding(vertical = 4.dp), Arrangement.spacedBy(8.dp)) {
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

internal fun ItemContent.User.watchAuthor(): String? {
    if (automatic != "watch") return null
    return watchNumber()?.let { "From watching #$it" } ?: "From watching a pull request"
}

internal class Sender(val name: String, val open: (() -> Unit)?)

@Composable
private fun senderOf(from: String, sessions: SubagentLinks): Sender {
    val away = remember(from) { AwaySession.ofSender(from) }
    if (away == null)
        return Sender(
            sessions.sessionTitle(from) ?: "another session",
            sessions.openSession?.let { { it(from) } },
        )
    return away.sender("a session on another computer")
}

@Composable
internal fun AwaySession.sender(unknown: String): Sender {
    val known = knownComputer(SubagentPlace(computer, "", session))
    val doors = LocalProjectDoors.current
    return Sender(
        known?.sessionTitle ?: unknown,
        if (known?.hasSession != true || doors == null) null
        else ({ doors.session(known.connection, session) }),
    )
}

private val longestMessage = 220.dp
private const val WIDEST_MESSAGE = 0.86f

@Composable
internal fun AtMessageEnd(content: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth(), Alignment.CenterEnd) {
        Box(Modifier.widthIn(max = maxWidth * WIDEST_MESSAGE)) { content() }
    }
}

internal fun Modifier.messageBubble(color: Color) =
    background(color, RoundedCornerShape(24.dp)).padding(horizontal = 18.dp, vertical = 12.dp)

@Composable
internal fun QuickReplyLine(reply: QuickReply) {
    val (line, content) = rememberQuickReply(reply)
    Text(
        if (reply.text.isEmpty()) AnnotatedString("Quick reply unavailable") else line,
        Modifier.padding(top = 4.dp),
        inlineContent = content,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
internal fun UserText(
    message: ItemContent.User,
    id: String? = null,
    sessions: SubagentLinks = SubagentLinks(),
    /** Whether a line above already says who sent it, so that it stands on the page in full. */
    bare: Boolean = false,
) {
    val watch = message.watchAuthor()
    val origin =
        if (message.forwarded == null) message.from?.let { senderOf(it, sessions) } else null
    val sender = origin?.let { revealHidden("From ${it.name}").text }
    val author =
        when (message.automatic) {
            "job-ended" -> "Sent when a job ended"
            "schedule" ->
                if (sender == null) "Sent by an automation" else "Sent by an automation · $sender"
            else -> watch ?: sender
        }
    val notes =
        remember(message.text, author) { if (author == null) notesIn(message.text) else null }
    val words =
        remember(message, watch == null, author == null) {
            when {
                watch != null -> SentText(emptyList(), revealHidden(message.text.forgePlain()).text)
                author != null ->
                    SentText(emptyList(), revealHidden(message.text.withThreadTitles()).text)
                notes != null -> SentText(emptyList(), "")
                else -> message.text.sentText(message.quotes)
            }
        }
    val (quotes, text) = words
    val pictures = LocalSessionPictures.current
    val (sent, files) =
        remember(message, pictures, id) {
            message.attachments.partition {
                pictures != null && id != null && it.kind == AttachmentKind.IMAGE
            }
        }
    val label =
        remember(message, files, author) {
            buildList {
                    if (text.isNotEmpty()) add(text)
                    files.forEach { add(revealHidden(it.description()).text) }
                }
                .joinToString("\n", prefix = if (bare) "" else "${author ?: "You"}: ")
        }
    var expanded by rememberSaveable { mutableStateOf(bare) }
    var overflow by remember { mutableStateOf(false) }
    var quoteOverflow by remember { mutableStateOf(false) }
    val style = conversationText
    val limit =
        with(LocalDensity.current) { (longestMessage.toPx() / style.lineHeight.toPx()).toInt() }
    val color = LocalMissionColor.current?.takeIf { author == null && message.automatic == null }
    @Composable
    fun Body() {
        Column(
            if (bare) Modifier
            else Modifier.messageBubble(color?.soft ?: MaterialTheme.colorScheme.primaryContainer)
        ) {
            if (author != null && !bare)
                Text(
                    author,
                    Modifier.testTag(
                            if (watch != null) "wake-author-${message.automaticId}"
                            else "message-from"
                        )
                        .then(
                            origin?.open?.let { open ->
                                Modifier.clip(MaterialTheme.shapes.small)
                                    .clickable(role = Role.Button, onClick = open)
                                    .heightIn(min = touchTarget)
                                    .wrapContentHeight()
                                    .clearAndSetSemantics {
                                        contentDescription = "Open session ${origin.name}"
                                        role = Role.Button
                                        onClick {
                                            open()
                                            true
                                        }
                                    }
                            } ?: Modifier.clearAndSetSemantics {}
                        ),
                    color =
                        if (origin?.open == null) Color.Unspecified
                        else MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelLarge,
                )
            if (notes != null) SentNoteLines(notes)
            if (pictures != null && id != null && sent.isNotEmpty()) {
                if (notes != null) Spacer(Modifier.height(12.dp))
                SentPictures(pictures, id, sent)
                if (text.isNotEmpty() || files.isNotEmpty()) Spacer(Modifier.height(8.dp))
            }
            for ((index, file) in files.withIndex()) {
                val folder = LocalSessionFolder.current
                val machine = remember(folder) { folder.newFiles?.invoke()?.machine }
                val pdf = folder.openPdf
                if (
                    machine != null &&
                        pdf != null &&
                        file.kind == AttachmentKind.FILE &&
                        isPdfName(file.name) &&
                        machine.offersPdf()
                ) {
                    Action(file.description(), "open-pdf-${file.id}") {
                        pdf(PdfUpload(file.id, file.name, file.size))
                    }
                    continue
                }
                Box(
                    Modifier.clearAndSetSemantics {
                        if (index == 0 && text.isEmpty()) contentDescription = label
                    }
                ) {
                    Revealed(file.description())
                }
                if (machine != null && isMediaName(file.name))
                    MediaFile(machine, MediaSource.Upload(file.id), file.name)
            }
            val lines = if (expanded) Int.MAX_VALUE else limit.coerceAtLeast(1)
            SentQuotes(words, message.names, expanded, lines) { quoteOverflow = true }
            val empty = message.attachments.isEmpty() && quotes.isEmpty() && notes == null
            if (text.isNotEmpty() || empty)
                SentWords(
                    text,
                    message.names,
                    Modifier.belowQuotes(quotes).semantics { contentDescription = label },
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = lines,
                    onTextLayout = {
                        overflow = it.hasVisualOverflow || it.isLineEllipsized(it.lineCount - 1)
                    },
                )
            if (!expanded && (overflow || quoteOverflow))
                Text(
                    "Show all",
                    Modifier.clip(MaterialTheme.shapes.small)
                        .clickable(role = Role.Button) { expanded = true }
                        .testTag("show-more")
                        .heightIn(min = touchTarget)
                        .wrapContentHeight(),
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelLarge,
                )
        }
    }
    if (bare && author != null) {
        if (message.text.isEmpty()) Body() else Copyable(message.text) { Body() }
        return
    }
    AtMessageEnd {
        val actions = LocalMessageActions.current
        val own = author == null && message.forwarded == null
        val prompt = own && message.automatic == null
        if (actions != null && id != null && own)
            OwnMessageMenu(id, message, actions, prompt) { Body() }
        else if (message.text.isEmpty()) Body() else Copyable(message.text, prompt) { Body() }
    }
}

private const val MOST_LINES = 6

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
    face: StepFace? = null,
    startsOpen: Boolean = false,
    runningSince: Long? = null,
    detail: @Composable () -> Unit,
) {
    var expanded by rememberSaveable(hasDetails, startsOpen) { mutableStateOf(startsOpen) }
    DisclosureRow(
        label,
        icon,
        line,
        expanded && hasDetails,
        "disclosure",
        face ?: StepFace(line.title, end = line.end),
        if (hasDetails) ({ expanded = !expanded }) else null,
        runningSince,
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
    face: StepFace,
    toggle: (() -> Unit)?,
    runningSince: Long? = null,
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
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        val error = LocalWhalesharkColors.current[ColorTokens.statusError]
        if (line.status == "running") RunningMark(size = 20.dp)
        else
            Icon(
                if (line.problem) LineIcons.circleX else icon,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = if (line.problem) error else muted,
            )
        Text(
            rememberFaceTitle(face, muted),
            Modifier.weight(1f),
            maxLines = if (expanded) MOST_LINES else 1,
            overflow =
                cutOf(
                    line.endsWithPath && face.folder.isEmpty(),
                    lines = if (expanded) MOST_LINES else 1,
                ),
            inlineContent = marks,
            style = quietText,
        )
        if (face.lines != null) Row(horizontalArrangement = countGap) { ChangeCounts(face.lines) }
        if (face.end.isNotEmpty()) Text(face.end, color = muted, style = quietText)
        if (runningSince != null) LongStepTime(runningSince, muted)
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
            Modifier.fillMaxWidth().padding(start = 36.dp, bottom = 8.dp).reveal(progress),
            MaterialTheme.shapes.medium,
            MaterialTheme.colorScheme.surfaceContainer,
        ) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                Column(Modifier.padding(12.dp), Arrangement.spacedBy(6.dp)) { detail() }
            }
        }
}

@Composable
private fun ToolRecord(
    run: ItemContent.ToolRun,
    since: Long,
    waits: Boolean,
    onParsed: () -> Unit,
) {
    val folder = LocalSessionFolder.current.path
    val line = remember(run, waits, folder) { run.line(waits, folder) }
    val face = remember(run, line, folder) { run.face(line, folder) }
    val tool = run.tool
    val hasDetails =
        tool !is Tool.Other ||
            !tool.input.isNullOrEmpty() ||
            !tool.output.output.isNullOrEmpty() ||
            tool.output.outputTruncated
    val runningSince = since.takeIf { run.status == ToolStatus.RUNNING && !waits }
    Disclosure(line.name, tool.icon, line, hasDetails, face, run.startsOpen, runningSince) {
        when (tool) {
            is Tool.Edit -> ConversationDiff(tool, named = tool.changes.size == 1)
            is Tool.Read -> Revealed(tool.subject())
            is Tool.Command -> {
                if (tool.needsRoom || tool.output.output.isNullOrEmpty()) Monospace(tool.command)
                tool.exitCode?.takeIf { it != 0L }?.let { Text("Exit $it") }
                Output(tool.output, onParsed, short = run.failed)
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
private fun Output(output: ToolOutput, onParsed: () -> Unit, short: Boolean = false) {
    var all by rememberSaveable { mutableStateOf(false) }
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
        val end = remember(it, short, all) { if (short && !all) it.end() else null }
        if (end != null) Action("Show all output", "show-output") { all = true }
        else if (it.hidden > 0) Text("${it.hidden} earlier lines not shown")
        Copyable(raw) { Monospace(end ?: it.text) }
    }
}

@Composable
internal fun RequestSubject(details: RequestDetails.Approval) {
    when (val subject = details.subject) {
        is ApprovalSubject.Command -> Wrapped(subject.command)
        is Tool.Edit -> ConversationDiff(subject)
        is ApprovalSubject.ToolCall -> {
            Revealed(subject.name)
            subject.input?.let { input ->
                if (
                    details.folderChoice != null ||
                        details.choices.any { it.reach == ChoiceReach.SESSION && it.words != null }
                )
                    Wrapped(input)
                else ToolInput(input)
            }
        }
    }
}

/** Whether a yes installs tools, for which it accepts the terms of their maker. */
internal val RequestDetails.installsTools
    get() = (this as? RequestDetails.Approval)?.installs != null

private fun toolsAnswer(accepted: Boolean) =
    if (accepted) "You accepted the Android tools" else "You did not want the Android tools now"

internal fun RequestDetails.heading() =
    when (this) {
        is RequestDetails.Secret -> mcp?.variable ?: label
        is RequestDetails.Approval -> asks ?: title
        is RequestDetails.Trust -> "Trust $folder?"
        is RequestDetails.Questions -> "The agent asked"
    }

private fun ItemContent.Request.words(): String {
    val result =
        when (outcome) {
            RequestOutcome.CANCELLED ->
                if ((details as? RequestDetails.Secret)?.mcpSaveFailed == true) "Could not save"
                else "Cancelled"
            RequestOutcome.OPEN -> "Waiting for you"
            RequestOutcome.DISMISSED ->
                if (details is RequestDetails.Secret) "Declined" else "Dismissed"
            RequestOutcome.ANSWERED ->
                when (val asked = details) {
                    is RequestDetails.Approval ->
                        if (details.installsTools) toolsAnswer(checkNotNull(choice).allows)
                        else if (allowedInFolder()) "Allowed in this folder"
                        else
                            messageAnswer()?.let { answer ->
                                instead?.let { "$answer: “$it”" } ?: answer
                            }
                                ?: instead?.let { "Denied: “$it”" }
                                ?: checkNotNull(choice).let {
                                    (if (it.allows) "Allowed: " else "Denied: ") +
                                        withoutEcho(it.label, it.allows)
                                }
                    is RequestDetails.Trust -> if (trusted == true) "Trusted" else "Not trusted"
                    is RequestDetails.Secret ->
                        if (asked.mcp != null) "Saved privately" else "Provided"
                    is RequestDetails.Questions -> null
                }
        }
    return buildList {
            add(details.heading())
            (details as? RequestDetails.Questions)?.questions?.forEach { add(it.text) }
            result?.let { add(it) }
        }
        .joinToString("\n")
}

/** The first line of what a request was about. */
internal fun RequestDetails.brief() =
    when (this) {
            is RequestDetails.Approval ->
                when (val subject = subject) {
                    is ApprovalSubject.Command -> subject.command
                    is Tool.Edit -> subject.subject()
                    is ApprovalSubject.ToolCall ->
                        if (installsTools) "Android tools" else subject.name
                }
            is RequestDetails.Trust -> folder
            is RequestDetails.Secret -> mcp?.variable ?: label
            is RequestDetails.Questions -> questions.first().title
        }
        .trim()
        .oneLine()

private fun ItemContent.Request.allowedInFolder(): Boolean {
    val selected = choice?.takeIf { it.allows } ?: return false
    return (details as? RequestDetails.Approval)?.folderChoice?.choice?.label == selected.label
}

internal fun ItemContent.Request.result() =
    when (outcome) {
        RequestOutcome.OPEN -> "Waiting"
        RequestOutcome.CANCELLED ->
            if ((details as? RequestDetails.Secret)?.mcpSaveFailed == true) "Could not save"
            else "Cancelled"
        RequestOutcome.DISMISSED ->
            if (details is RequestDetails.Secret) "Declined" else "Dismissed"
        RequestOutcome.ANSWERED ->
            when (val asked = details) {
                is RequestDetails.Approval ->
                    when {
                        allowedInFolder() -> "Allowed in this folder"
                        allowedForSession() -> "Allowed for this session"
                        checkNotNull(choice).allows -> "Allowed"
                        else -> "Denied"
                    }
                is RequestDetails.Trust -> if (trusted == true) "Trusted" else "Not trusted"
                is RequestDetails.Secret -> if (asked.mcp != null) "Saved privately" else "Provided"
                is RequestDetails.Questions -> "Answered"
            }
    }

@Composable
private fun RequestRecord(record: ItemContent.Request, open: () -> Unit) {
    val refused =
        record.outcome != RequestOutcome.ANSWERED ||
            record.choice?.allows == false ||
            record.trusted == false
    val icon =
        when {
            record.outcome == RequestOutcome.OPEN -> LineIcons.circleHelp
            refused -> LineIcons.x
            else -> LineIcons.check
        }
    val result = record.questionResult()?.words ?: record.result()
    val line =
        remember(record, result) {
            val about = record.instead?.let { "“${it.oneLine()}”" } ?: record.details.brief()
            val pi =
                (record.details as? RequestDetails.Questions)?.questions?.singleOrNull()?.takeIf {
                    it.piDialog != null
                }
            val answer = record.answers?.singleOrNull()
            if (pi != null && answer != null)
                return@remember "${pi.title} · ${answer.written ?: answer.chosen.joinToString()}"
            record.choice?.takeIf { record.details.installsTools }?.let { toolsAnswer(it.allows) }
                ?: record.messageAnswer()
                ?: "$result · $about"
        }
    QuietLine(
        line,
        "record",
        icon = icon,
        hidden = record.details !is RequestDetails.Questions,
        open = open,
    )
}

/** What was asked, in full, and what came of it. */
@Composable
internal fun RecordSheet(
    record: ItemContent.Request,
    item: String? = null,
    pictures: SessionPictures? = null,
    actions: @Composable () -> Unit = {},
    close: () -> Unit,
) {
    val details = record.details
    val result = record.questionResult()
    Sheet(if (result == null) record.result() else details.heading(), close) {
        Column(
            Modifier.weight(1f, fill = false)
                .testTag("record-sheet")
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            if (details is RequestDetails.Questions && result != null) {
                for ((index, question) in details.questions.withIndex()) QuestionRecord(
                    index,
                    question,
                    record.answers?.get(index),
                    item,
                    pictures,
                )
                QuestionAttribution(result, close)
            } else
                Mark(
                    requestIcon(details),
                    record.words(),
                    hidden = details !is RequestDetails.Questions,
                )
            if (details is RequestDetails.Approval) {
                if (details.message != null) MessageWords(details)
                else if (!details.installsTools) RequestSubject(details)
                details.reason?.let { Revealed(it) }
            }
            actions()
        }
    }
}

internal fun requestIcon(details: RequestDetails) =
    when (details) {
        is RequestDetails.Approval ->
            when (val subject = details.subject) {
                is ApprovalSubject.Command -> LineIcons.terminal
                is Tool.Edit -> subject.icon
                is ApprovalSubject.ToolCall ->
                    when {
                        details.installsTools -> LineIcons.download
                        details.message != null -> LineIcons.messageSquare
                        else -> LineIcons.wrench
                    }
            }
        is RequestDetails.Questions -> LineIcons.circleHelp
        is RequestDetails.Secret -> LineIcons.keyRound
        is RequestDetails.Trust -> LineIcons.folder
    }

internal fun ItemContent.AgentSwitch.words(): String {
    if (from.id == to.id) return "Started the agent anew"
    val same = from.name.oneLine() == to.name.oneLine()
    fun name(agent: SwitchedAgent) = agent.name.oneLine() + if (same) " (${agent.id})" else ""
    val left = if (leftOut > 0) ", $leftOut earlier entries left out of the handover" else ""
    return "Switched from ${name(from)} to ${name(to)}$left"
}
