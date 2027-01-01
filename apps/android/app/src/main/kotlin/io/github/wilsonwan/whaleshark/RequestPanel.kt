package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val roomForForm = 204.dp
internal val roomForApproval = 160.dp
internal val tallestSubject = 220.dp
internal val requestEdge = 1.5.dp

internal val requestEdgeColor
    @Composable
    get() =
        LocalWhalesharkColors.current.let {
            lerp(it[ColorTokens.statusApprBorder], it[ColorTokens.statusApprBadgeFg], 0.25f)
        }

internal fun requestHeading(kind: String?) =
    when (kind) {
        "secret" -> "Secret requested" to LineIcons.keyRound
        "approval" -> "Approval needed" to LineIcons.shieldQuestion
        "question" -> "Question from the agent" to LineIcons.circleHelp
        "trust" -> "Trust needed" to LineIcons.folder
        else -> "The agent needs you" to LineIcons.circleAlert
    }

/** What the title of an open request says. */
internal fun RequestDetails.title(agent: String) =
    when (this) {
        is RequestDetails.Approval -> asks ?: title
        is RequestDetails.Secret ->
            mcp?.let { "Save ${it.variable} for ${it.name}?" } ?: "$agent needs a secret"
        is RequestDetails.Trust -> "Trust this folder?"
        is RequestDetails.Questions ->
            if (questions.size == 1) "$agent has a question"
            else "$agent has ${questions.size} questions"
    }

/** A request that waits, and its place among [open] ones in the session. */
internal class Ask(
    val request: PendingRequest?,
    val connection: Connected?,
    val agent: String,
    val open: Int = 1,
    /** The requests about files that are asked as one with [request], itself among them. */
    val files: List<WaitingFile> = emptyList(),
    /** Whether the session belongs to a project, where a press answers a single question. */
    val inProject: Boolean = false,
) {
    val live = connection?.takeIf { request?.closed == false }
    val read = if (live == null) null else request?.details(live)
    val details = (read as? SessionResult.Success)?.value
    val heading = requestHeading(request?.summary?.kind)
    private val joined = files.firstOrNull()?.details
    val icon =
        if (joined?.filesKind == FilesKind.READS) LineIcons.file
        else (joined ?: details)?.let(::requestIcon) ?: heading.second
    val title = if (files.isNotEmpty()) files.title() else details?.title(agent) ?: heading.first
    val known = details != null || files.isNotEmpty()
}

/** With [scrolls], which says whether the person moves the page, it waits again when it moved. */
@Composable
internal fun RequestPanel(
    ask: Ask,
    room: Dp,
    files: TogetherAnswers? = null,
    scrolls: (() -> Boolean)? = null,
    collapse: () -> Unit,
) {
    val request = ask.request
    val live = ask.live
    val details = ask.details
    val announce = remember(request) { request?.announced != true }
    SideEffect { request?.announced = true }
    val dispatch = remember(request) { SecretDispatch() }
    DisposableEffect(dispatch) { onDispose { dispatch.dispose() } }
    val density = LocalDensity.current
    var answerHeight by remember(request, density) { mutableStateOf(touchTarget) }
    val approval = details is RequestDetails.Approval || ask.files.isNotEmpty()
    val roomForBody = if (approval) roomForApproval else roomForForm
    val fits = ask.known && room >= roomForBody + answerHeight
    val place = remember(request) { FixedPlace() }
    val fixed =
        place.of(
            fits,
            writing = request?.instead?.input?.focused == true || request?.spokenAnswer != null,
        )

    val ids = ask.files.map { it.id }
    val rest = remember(request, ids) { CardRest() }
    SideEffect { if (ask.inProject) rest.shows(details.single != null) }
    rest.Settles()
    val guard = rest.guard
    val joined = remember(request) { JoinedRows() }
    LaunchedEffect(joined, ids) {
        if (request != null) joined.see(ids.ifEmpty { listOf(request.summary.id) })
    }
    SideEffect { files?.show(ask.files) }

    @Composable
    fun Buttons() {
        if (request == null || live == null || !ask.known) return
        Column(
            Modifier.fillMaxWidth().onSizeChanged {
                answerHeight = with(density) { it.height.toDp() }
            }
        ) {
            if (files != null && ask.files.isNotEmpty())
                FilesAnswer(ask.files, request, files, live, guard)
            else if (details is RequestDetails.Approval) ApprovalAnswer(details, request, live)
            else if (details != null)
                Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                    RequestButtons(details, request, live, dispatch, ask.inProject)
                }
            PausedNote(request.pause, Modifier.padding(start = 18.dp, end = 12.dp, bottom = 8.dp))
        }
    }
    val colors = LocalWhalesharkColors.current
    val amber = colors[ColorTokens.statusApprBadgeFg]
    val highlight = remember(request) { Animatable(0f) }
    LaunchedEffect(highlight) {
        if (announce && live != null && coroutineContext[MotionDurationScale]?.scaleFactor != 0f) {
            highlight.snapTo(1f)
            highlight.animateTo(0f, tween(900))
        }
    }
    Surface(
        Modifier.fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .heightIn(max = room)
            .then(
                if (scrolls == null) Modifier
                else
                    Modifier.onGloballyPositioned {
                        val top = it.positionInWindow().y
                        rest.placed(top, top + it.size.height, scrolls())
                    }
            )
            .testTag("request")
            .semantics {
                contentDescription = "Request from the agent"
                isTraversalGroup = true
            }
            .guarded(guard),
        boxShape,
        LocalLookColors.current.box,
        border =
            BorderStroke(
                requestEdge + 1.5.dp * highlight.value,
                lerp(requestEdgeColor, amber, highlight.value),
            ),
    ) {
        OnBox {
            Column {
                RequestTop(ask, amber, announce, collapse)
                val scroll = rememberScrollState()
                Column(
                    Modifier.weight(1f, fill = false)
                        .fillMaxWidth()
                        .testTag("request-body")
                        .requestScrollBar(scroll, amber)
                        .verticalScroll(scroll)
                ) {
                    RequestBody(ask, request, guard, files, joined)
                    if (!fixed) Buttons()
                    if (request?.sheet == null)
                        request?.failure?.let {
                            Box(Modifier.padding(start = 18.dp, end = 18.dp, bottom = 12.dp)) {
                                MessageLine(it)
                            }
                        }
                }
                if (request?.busy == true && ask.known)
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                if (fixed) {
                    if (scroll.canScrollForward) HorizontalDivider()
                    Buttons()
                }
            }
        }
    }
}

@Composable
private fun RequestBody(
    ask: Ask,
    request: PendingRequest?,
    guard: AnswerGuard,
    files: TogetherAnswers?,
    joined: JoinedRows,
) {
    val live = ask.live
    val read = ask.read
    val details = ask.details
    Column(
        Modifier.padding(start = 18.dp, end = 18.dp, bottom = 12.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        if (request == null) Text(NEWER_REQUEST)
        else if (files != null && ask.files.isNotEmpty())
            FilesAsked(ask.files, files, joined, request.able)
        else if (live != null) {
            if (read == null && request.failure == null) Text("Loading the request…")
            if (read is SessionResult.Failure) {
                MessageLine(read.message)
                if (read.message != NEWER_REQUEST)
                    Action("Try again", "retry-request") { request.retry(live) }
            }
            if (details != null) RequestBody(details, request, live, ask.inProject)
        }
        if (guard.covered) MessageLine(COVERED)
    }
}

private val dragDistance = 32.dp

/** Dragging down calls [away] and dragging up calls [closer], as soon as it is far enough. */
@Composable
private fun Modifier.dragged(away: () -> Unit = {}, closer: () -> Unit = {}): Modifier {
    val far = with(LocalDensity.current) { dragDistance.toPx() }
    var moved by remember { mutableFloatStateOf(0f) }
    return draggable(
        rememberDraggableState { change ->
            val before = moved
            moved += change
            if (before < far && moved >= far) away()
            if (before > -far && moved <= -far) closer()
        },
        Orientation.Vertical,
        onDragStarted = { moved = 0f },
    )
}

@Composable
private fun RequestTop(ask: Ask, color: Color, announce: Boolean, collapse: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.fillMaxWidth()
            .dragged(away = collapse)
            .clickable(onClickLabel = "Collapse", role = Role.Button, onClick = collapse)
            .testTag("request-top")
    ) {
        Box(
            Modifier.align(Alignment.CenterHorizontally)
                .padding(top = 8.dp)
                .size(32.dp, 4.dp)
                .background(MaterialTheme.colorScheme.outlineVariant, CircleShape)
        )
        Row(
            Modifier.heightIn(min = touchTarget).padding(horizontal = 18.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(ask.icon, contentDescription = null, Modifier.size(20.dp), tint = color)
            Text(
                shownTitle(ask),
                Modifier.weight(1f).semantics {
                    heading()
                    if (announce) liveRegion = LiveRegionMode.Polite
                },
                inlineContent = marks,
                style = requestTitle,
            )
            if (ask.open > 1)
                Text(
                    "1 of ${ask.open}",
                    Modifier.testTag("request-count"),
                    color = muted,
                    style = quietText,
                )
            Icon(
                LineIcons.chevronDown,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = muted,
            )
        }
    }
}

internal val requestTitle
    @Composable get() = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium)

/** The line above the message box that a collapsed request leaves. */
@Composable
internal fun RequestLine(ask: Ask, show: () -> Unit) {
    val (words, detail) = ask.short()
    val name = remember(words, detail) { revealHidden("$words $detail".trim()).text }
    Row(
        Modifier.fillMaxWidth()
            .dragged(closer = show)
            .clickable(onClickLabel = "Show", role = Role.Button, onClick = show)
            .testTag("request-line")
            .semantics(mergeDescendants = true) { contentDescription = name }
            .heightIn(min = touchTarget)
            .padding(start = 18.dp, top = 4.dp, end = 18.dp),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            ask.icon,
            contentDescription = null,
            Modifier.size(20.dp),
            tint = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
        )
        val limit = lineLimit
        if (limit > 1)
            Column(Modifier.weight(1f)) {
                LineWords(words, Modifier, limit)
                if (detail.isNotEmpty()) LineDetail(detail, ask.quotes, Modifier, limit)
            }
        else {
            LineWords(words, Modifier.weight(1f, fill = detail.isEmpty()), limit)
            if (detail.isNotEmpty()) LineDetail(detail, ask.quotes, Modifier.weight(1.4f), limit)
        }
        if (ask.open > 1)
            Text(
                "1 of ${ask.open}",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = quietText,
            )
        Text(
            "Show",
            color = MaterialTheme.colorScheme.primary,
            style = quietText.copy(fontWeight = FontWeight.Medium),
        )
    }
}

@Composable
private fun LineWords(words: String, modifier: Modifier, limit: Int) =
    Text(
        remember(words) { revealHidden(words) },
        modifier,
        inlineContent = marks,
        maxLines = limit,
        overflow = TextOverflow.Ellipsis,
        style = quietText.copy(fontWeight = FontWeight.Medium),
    )

@Composable
private fun LineDetail(detail: String, quotes: Boolean, modifier: Modifier, limit: Int) =
    Text(
        remember(detail) { revealHidden(detail) },
        modifier,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        maxLines = limit,
        overflow = TextOverflow.Ellipsis,
        style = if (quotes) codeStyle(quietText) else quietText,
    )

private val Ask.quotes
    get() = (details as? RequestDetails.Approval)?.subject is ApprovalSubject.Command

private fun Ask.short(): Pair<String, String> =
    if (files.isNotEmpty()) title to files.joinToString { it.details.filesNamed().name }
    else
        when (val asked = details) {
            null -> heading.first to ""
            is RequestDetails.Approval ->
                asked.sentence?.let { it to "" }
                    ?: when (asked.subject) {
                        is ApprovalSubject.Command -> PLAIN_COMMAND_WORDS
                        is Tool.Edit -> "Wants to edit"
                        is ApprovalSubject.ToolCall -> "Wants to use"
                    } to asked.brief()
            is RequestDetails.Secret -> "Needs a secret" to asked.brief()
            is RequestDetails.Trust -> "Trust this folder?" to asked.brief()
            is RequestDetails.Questions -> {
                val count = asked.questions.size
                val answered =
                    asked.questions.indices.count { index ->
                        val response = request?.responses?.getOrNull(index) ?: return@count false
                        val given =
                            if (inProject && asked.single != null) response.withoutChoice()
                            else response
                        !request.waitingForFiles(index) &&
                            given.answer().fits(asked.questions[index])
                    }
                (if (count == 1) "A question" else "$count questions") to
                    (if (answered == 0) asked.brief() else "$answered of $count answered")
            }
        }

internal fun Modifier.requestScrollBar(scroll: ScrollState, color: Color) = drawBehind {
    val range = scroll.maxValue
    val inset = 12.dp.toPx()
    val track = size.height - 2 * inset
    if (range <= 0 || range == Int.MAX_VALUE || track <= 0) return@drawBehind

    val edge = 7.dp.toPx()
    val x = if (layoutDirection == LayoutDirection.Ltr) size.width - edge else edge
    val length =
        (track * size.height / (size.height + range)).coerceAtLeast(minOf(20.dp.toPx(), track / 2))
    val start = inset + (track - length) * scroll.value / range
    val width = 3.dp.toPx()
    drawLine(
        color,
        Offset(x, inset),
        Offset(x, inset + track),
        width,
        StrokeCap.Round,
        alpha = 0.16f,
    )
    drawLine(
        color,
        Offset(x, start),
        Offset(x, start + length),
        width,
        StrokeCap.Round,
        alpha = 0.72f,
    )
}

/** What an approval is about, in full. Edits, which can be long, scroll in a box of their own. */
@Composable
private fun Subject(details: RequestDetails.Approval) {
    val box =
        if (details.subject is Tool.Edit)
            Modifier.heightIn(max = tallestSubject).verticalScroll(rememberScrollState())
        else Modifier
    Column(
        Modifier.fillMaxWidth().testTag("request-subject").then(box),
        Arrangement.spacedBy(6.dp),
    ) {
        RequestSubject(details)
    }
}

@Composable
internal fun Explained(text: String) =
    Text(
        remember(text) { revealHidden(text) },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        style = MaterialTheme.typography.bodyMedium,
    )

/** What [details] ask for, in full. Questions are answered in it. */
@Composable
internal fun RequestBody(
    details: RequestDetails,
    request: PendingRequest,
    live: Connected? = null,
    inProject: Boolean = false,
) {
    when (details) {
        is RequestDetails.Secret -> {
            ProvideTextStyle(requestTitle) { Revealed(details.label) }
            details.reason?.let { Explained(it) }
            Explained(
                if (details.mcp != null)
                    "This computer saves the key privately. The agent never receives it."
                else "The agent gets the value. This app does not keep it."
            )
        }
        is RequestDetails.Approval if details.installsTools -> ToolsAsked(details, request)
        is RequestDetails.Approval if details.message != null -> MessageAsked(details)
        is RequestDetails.Approval -> {
            details.agentWords()?.let { Explained(it) }
            val folder = details.folderChoice
            if (
                folder != null &&
                    FOLDER_APPROVALS in live?.features.orEmpty() &&
                    request.reach == folder.choice.id
            ) {
                Explained("For this agent in this folder, including future sessions")
                Wrapped(folder.path)
                Explained(checkNotNull(folder.choice.words))
            }
            Subject(details)
            (details.subject as? ApprovalSubject.ToolCall)?.let {
                RunsOnHub(it.name, request.connection)
            }
            details.more?.let {
                ProvideTextStyle(MaterialTheme.typography.bodyMedium) { Revealed(it) }
            }
            details.reason?.let { Explained(it) }
        }
        is RequestDetails.Trust -> {
            Wrapped(details.folder)
            details.why?.let { Explained(it) }
        }
        is RequestDetails.Questions if inProject && details.single != null -> {
            val question = details.questions.single()
            QuestionBox(question, 0) {
                SingleChoices(question, request, live) { field -> field(Modifier) }
            }
        }
        is RequestDetails.Questions ->
            details.questions.forEachIndexed { index, question ->
                QuestionGroup(
                    request,
                    question,
                    index,
                    request.responses[index],
                    request.able,
                    inProject,
                ) {
                    request.update(index, it)
                }
            }
    }
}

@Composable
internal fun ButtonPair(content: @Composable () -> Unit) {
    Layout(content, Modifier.fillMaxWidth()) { buttons, bounds ->
        val gap = 8.dp.roundToPx()
        val half = (bounds.maxWidth - gap) / 2
        val row =
            half >= touchTarget.roundToPx() &&
                buttons.all {
                    it.maxIntrinsicWidth(Constraints.Infinity) <= half
                }
        val width = if (row) half else bounds.maxWidth
        val height = if (row) buttons.maxOf { it.maxIntrinsicHeight(width) } else 0
        val size = Constraints(minWidth = width, maxWidth = width, minHeight = height)
        val first = buttons[0].measure(size)
        val second = buttons[1].measure(size)
        layout(
            bounds.maxWidth,
            if (row) maxOf(first.height, second.height) else first.height + second.height,
        ) {
            first.placeRelative(0, 0)
            if (row) second.placeRelative(bounds.maxWidth - width, 0)
            else second.placeRelative(0, first.height)
        }
    }
}

@Composable
internal fun RequestButtons(
    details: RequestDetails,
    request: PendingRequest,
    connection: Connected,
    dispatch: SecretDispatch,
    inProject: Boolean = false,
) {
    val enabled = request.able
    fun submit(answer: Answer) = request.answer(connection, answer)
    when (details) {
        is RequestDetails.Secret ->
            ButtonPair {
                AnswerButton("Decline", "decline-secret", enabled) {
                    request.secret(connection, details, dispatch, null)
                }
                AnswerButton(
                    if (details.mcp != null) "Enter key" else "Give the secret",
                    "give-secret",
                    enabled,
                    main = true,
                ) {
                    request.show(connection, details)
                }
            }
        is RequestDetails.Approval -> Unit
        is RequestDetails.Trust ->
            ButtonPair {
                AnswerButton(
                    "Don't trust",
                    "refuse-folder",
                    enabled,
                    Modifier.markUnsent(request.unsent == "false"),
                ) {
                    submit(Answer.Trust(false))
                }
                AnswerButton(
                    "Trust",
                    "trust-folder",
                    enabled,
                    Modifier.markUnsent(request.unsent == "true"),
                    main = true,
                ) {
                    submit(Answer.Trust(true))
                }
            }
        is RequestDetails.Questions -> {
            val pressed = details.single?.takeIf { inProject }
            ButtonPair {
                AnswerButton(
                    "Dismiss",
                    "dismiss-request",
                    enabled,
                    Modifier.markUnsent(request.unsent == "dismiss"),
                ) {
                    submit(Answer.Dismiss)
                }
                if (pressed == null || request.takesWords(pressed))
                    SendAnswers(
                        details,
                        request,
                        connection,
                        Modifier.fillMaxWidth(),
                        inWords = pressed != null,
                    )
                else Spacer(Modifier)
            }
        }
    }
}

/**
 * Sends what the person chose and wrote, once every question has an answer. With [inWords] it sends
 * only what they wrote.
 */
@Composable
internal fun SendAnswers(
    details: RequestDetails.Questions,
    request: PendingRequest,
    connection: Connected,
    modifier: Modifier = Modifier,
    inWords: Boolean = false,
) {
    val responses = request.responses
    val speaking = request.spokenAnswer
    val answer =
        Answer.Questions(responses.map { (if (inWords) it.withoutChoice() else it).answer() })
    val disabled =
        when {
            request.busy -> "Sending the answer."
            !request.able -> "The project is paused."
            speaking?.sendsWhenWritten == true -> "Finishing dictation."
            responses.any { it.written.attempted != null } -> "Correct the answers over the limit."
            request.waitingForFiles -> "Wait for uploads or remove failed attachments."
            !answer.matches(details) &&
                (speaking == null ||
                    answer.answers.indices.any {
                        it != speaking.index && !answer.answers[it].fits(details.questions[it])
                    }) -> "Answer every question."
            else -> null
        }
    Action(
        "Send",
        "send-answer",
        modifier.semantics { if (disabled != null) stateDescription = disabled },
        disabled == null,
        Look.FILLED,
    ) {
        request.sendAnswers(connection, inWords)
    }
}

@Composable
internal fun AnswerButton(
    text: String,
    tag: String,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    main: Boolean = false,
    choose: () -> Unit,
) =
    Action(
        text,
        tag,
        enabled = enabled,
        look = if (main) Look.FILLED else Look.TONAL,
        modifier = modifier.fillMaxWidth(),
        onClick = choose,
    )

/** Keeps the answer where it stands while the person writes, or the keyboard would close. */
internal class FixedPlace {
    private var fixed = false

    fun of(fits: Boolean, writing: Boolean): Boolean {
        if (!writing) fixed = fits
        return fixed
    }
}

@Composable
internal fun ApprovalAnswer(
    details: RequestDetails.Approval,
    request: PendingRequest,
    connection: Connected,
) {
    val enabled = request.able
    val instead =
        request.instead.takeIf { SAY_INSTEAD in connection.features && !details.installsTools }
    val writing = instead?.writing == true
    val folder = details.folderChoice?.takeIf { FOLDER_APPROVALS in connection.features }
    val offered = details.choices + listOfNotNull(folder?.choice)
    val reaches =
        remember(details, folder) {
            val ordinary = details.choices.reaches(details.reason)
            if (folder == null || ordinary == null) ordinary
            else
                ordinary +
                    Reach(
                        folder.choice,
                        ChoiceReach.ALWAYS,
                        "In this folder, including future sessions",
                        "Allow in this folder",
                    )
        }
    val reach = reaches?.let { all ->
        all.find { it.choice.id == request.reach } ?: all.first()
    }
    Column {
        if (reaches != null && reach != null && reaches.show() && !writing) {
            ReachLine(reaches, reach, enabled) { request.reach = it.choice.id }
            HorizontalDivider(Modifier.padding(horizontal = 18.dp))
        }
        instead?.let { InsteadField(it, connection, enabled) }
        Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            if (instead != null && writing) {
                val refusal = details.choices.first { !it.allows }
                AnswerButton(
                    "Send",
                    "send-instead",
                    enabled && !instead.sendsWhenWritten && instead.problem == null,
                    main = true,
                ) {
                    instead.send {
                        request.answer(connection, Answer.Approval(refusal.id, it))
                    }
                }
            } else
                ApprovalButtons(
                    if (reaches == null) details.choices else offered,
                    reach,
                    enabled,
                    request.unsent,
                ) {
                    request.answer(connection, Answer.Approval(it.id))
                }
        }
    }
}

/**
 * The first choice that denies and the first that allows stand side by side, the rest under. With a
 * [reach], its choice is the only one that allows.
 */
@Composable
private fun ApprovalButtons(
    offered: List<ApprovalChoice>,
    reach: Reach?,
    enabled: Boolean,
    unsent: String?,
    choose: (ApprovalChoice) -> Unit,
) {
    val choices =
        remember(offered, reach) {
            offered.inWords().mapNotNull {
                when {
                    reach == null || !it.allows -> it
                    it.id == reach.choice.id -> it.copy(label = reach.button)
                    else -> null
                }
            }
        }
    val deny = choices.firstOrNull { !it.allows }
    val allow = choices.firstOrNull { it.allows }
    @Composable
    fun Choice(choice: ApprovalChoice, modifier: Modifier, quiet: Boolean = false) {
        val text = remember(choice) { revealHidden(choice.label) }
        val ambiguous = choices.any { it.label == choice.label && it.allows != choice.allows }
        val name =
            when {
                !ambiguous -> text.text
                choice.allows -> "${text.text}, allows"
                else -> "${text.text}, denies"
            }
        val tag = "choice-${offered.indexOfFirst { it.id == choice.id }}"
        val named = modifier.semantics {
            contentDescription = name
            if (choice.id == unsent) stateDescription = "Not sent"
            if (!choice.allows) traversalIndex = 1f
        }
        val words: @Composable RowScope.() -> Unit = {
            if (choice.id == unsent) Text("Not sent · ")
            Text(
                text,
                Modifier.clearAndSetSemantics { this.text = text },
                inlineContent = marks,
                textAlign = TextAlign.Center,
            )
        }
        if (quiet)
            TextButton(
                { choose(choice) },
                named.heightIn(min = touchTarget).testTag(tag),
                enabled,
                colors =
                    ButtonDefaults.textButtonColors(
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant
                    ),
                content = words,
            )
        else
            Action(
                tag,
                enabled,
                if (choice.allows) Look.FILLED else Look.TONAL,
                named,
                { choose(choice) },
                words,
            )
    }
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        val wide = Modifier.fillMaxWidth()
        if (deny != null && allow != null)
            ButtonPair {
                Choice(deny, wide)
                Choice(allow, wide)
            }
        else listOfNotNull(deny, allow).forEach { Choice(it, wide) }
        for (choice in choices) if (choice !== deny && choice !== allow)
            Choice(choice, wide, quiet = true)
    }
}

@Composable
private fun QuestionBox(
    question: Question,
    index: Int,
    modifier: Modifier = Modifier,
    answers: @Composable () -> Unit,
) {
    val title = remember(question) { revealHidden(question.title) }
    Column(
        Modifier.fillMaxWidth()
            .testTag("question-$index")
            .semantics {
                contentDescription = title.text
                isTraversalGroup = true
            }
            .then(modifier)
    ) {
        question.header?.let { Explained(it) }
        Text(
            title,
            Modifier.padding(bottom = 4.dp),
            inlineContent = marks,
            style = requestTitle,
        )
        if (question.piDialog?.method == "confirm" && question.body.isNotEmpty())
            Revealed(question.body)
        answers()
    }
}

@Composable
private fun QuestionGroup(
    request: PendingRequest,
    question: Question,
    index: Int,
    response: Response,
    enabled: Boolean,
    inProject: Boolean,
    update: ((Response) -> Response) -> Unit,
) {
    QuestionBox(
        question,
        index,
        if (question.multiple) Modifier else Modifier.selectableGroup(),
    ) {
        if (question.multiple && question.minItems == null && question.maxItems == null)
            Explained("Choose one or more")
        for ((i, option) in question.options.withIndex()) {
            val selected = option.label in response.selected
            val words =
                remember(option, inProject) {
                    if (inProject) choiceWords(option.label) else ChoiceWords(option.label, false)
                }
            val description = remember(option) { option.description?.let(::revealHidden) }
            if (i > 0) HorizontalDivider()
            val choose = {
                if (!question.multiple) request.spokenAnswer?.takeIf { it.index == index }?.cancel()
                update { it.choose(option.label, question.multiple) }
            }
            val action =
                if (question.multiple)
                    Modifier.toggleable(selected, enabled, Role.Checkbox) { choose() }
                else Modifier.selectable(selected, enabled, Role.RadioButton, onClick = choose)
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clip(MaterialTheme.shapes.small)
                    .testTag("option-$index-$i")
                    .then(action)
                    .semantics {
                        contentDescription =
                            listOfNotNull(words.spoken, description?.text).joinToString("\n")
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (question.multiple) Checkbox(selected, null, enabled = enabled)
                else RadioButton(selected, null, enabled = enabled)
                Column(Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
                    ChoiceLabel(words)
                    description?.let {
                        Text(
                            it,
                            Modifier.clearAndSetSemantics { text = it },
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            inlineContent = marks,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
        }
        if (question.written) {
            if (question.options.isNotEmpty()) HorizontalDivider()
            WrittenPart(request, question, index, response, enabled, update = update)
        }
    }
}

/** The field for an answer to [question] in own words, with its files and what is wrong with it. */
@Composable
internal fun WrittenPart(
    request: PendingRequest,
    question: Question,
    index: Int,
    response: Response,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    update: ((Response) -> Response) -> Unit,
) {
    val agent = request.attachmentAgent()
    val box = remember(request, question, index) { request.field(index, question) }
    val input = box.input
    val focus = remember(input) { FocusRequester() }
    DisposableEffect(input) { onDispose { input.focus(false) } }
    if (response.written.chips.isNotEmpty())
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            Arrangement.spacedBy(8.dp),
        ) {
            response.written.chips.forEachIndexed { at, chip ->
                key(chip) {
                    DraftAttachment(
                        chip,
                        at,
                        !enabled || box.dictating,
                        {},
                        agent?.let { { request.retryFile(index, chip) } },
                    ) {
                        update { it.copy(written = it.written.withChips(it.written.chips - chip)) }
                    }
                }
            }
        }
    if (box.dictating) Box(Modifier.fillMaxWidth(), Alignment.Center) { RecordingLevel(box) }
    WrittenAnswer(
        input.value,
        question.piDialog?.placeholder
            ?: if (question.options.isEmpty() || question.piDialog != null) "Your answer"
            else "Something else",
        "written-$index",
        remember(question) { revealHidden(question.title) }.text,
        enabled,
        modifier.dictationKeys(box).focusRequester(focus).onFocusChanged {
            input.focus(it.isFocused)
        },
        isError = response.written.attempted != null,
        trailing = inlineMicrophone(box, focus, enabled),
        leading = {
            when {
                agent == null -> Icon(LineIcons.pencil, null, Modifier.size(20.dp))
                !enabled || box.dictating -> PlusButton("attach-off", enabled = false) {}
                else ->
                    AttachButton(
                        agent.images,
                        agent.files,
                        request to index,
                        request.photoDestination(index),
                        { request.able && request.attachmentAgent() == agent },
                        request.addingTo == index,
                        { request.addingTo = if (it) index else null },
                        picking = { active ->
                            if (active) request.picking.add(index)
                            else request.picking.remove(index)
                        },
                    ) { files, errors ->
                        request.attach(index, files, errors)
                    }
            }
        },
    ) {
        input.change(it)
    }
    response.written.warning("Answers", ProtocolLimits.MAX_WRITTEN_LENGTH)?.let { MessageLine(it) }
    box.failure?.let { MessageLine(it) }
    DictationNotes(box)
}

/** An answer in the person's own words, as one more line among the options. */
@Composable
internal fun WrittenAnswer(
    value: TextFieldValue,
    hint: String,
    tag: String,
    question: String,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    isError: Boolean = false,
    trailing: (@Composable () -> Unit)? = null,
    leading: @Composable () -> Unit = { Icon(LineIcons.pencil, null, Modifier.size(20.dp)) },
    change: (TextFieldValue) -> Unit,
) {
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        TextField(
            value,
            change,
            modifier
                .fillMaxWidth()
                .layout { measurable, constraints ->
                    val inset = fieldInset.roundToPx()
                    val width = constraints.maxWidth + 2 * inset
                    val field = measurable.measure(constraints.copy(width, width))
                    layout(constraints.maxWidth, field.height) { field.place(-inset, 0) }
                }
                .testTag(tag)
                .semantics { contentDescription = "$hint: $question" },
            enabled,
            placeholder = { Text(hint) },
            leadingIcon = leading,
            trailingIcon = trailing,
            isError = isError,
            maxLines = 8,
            colors = clearField(),
        )
    }
}

/** Puts the icon of the field, which has a fixed target around it, under the marks above it. */
private val fieldInset = 14.dp
