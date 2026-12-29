package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionAsk
import io.github.wilsonwan.whaleshark.protocol.QuestionAnswer
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlin.math.abs

private val cardSide = 18.dp

/**
 * What a window needs so that a field and its button can stand below each other over a keyboard.
 */
internal val lowForWriting = 480.dp

/** The one question that a press on a choice answers. */
private val RequestDetails?.single
    get() = (this as? RequestDetails.Questions)?.questions?.singleOrNull()?.takeIf { !it.multiple }

private fun CardFace.heading(): String {
    val name = revealHidden((thread?.title ?: title).orEmpty().oneLine()).text
    val owner = if (thread == null) "the session" else "the thread"
    return when (request?.kind) {
        null -> if (kept == null) "The coordinator asks" else "Question from $owner $name"
        "approval" -> "Permission for $name"
        "trust" -> "Trust question from $owner $name"
        "secret" -> "Secret for $name"
        else -> "Question from $owner $name"
    }
}

/** What waits for the person at this place of the chat, or what came of it. */
@Composable
internal fun MissionCard(row: ConversationRow) {
    val cards = LocalChatCards.current ?: return
    val key = row.key
    val state = remember(cards, key) { cards.face(key) } ?: return
    val face = state.value
    val rest = remember(cards, key) { cards.rest(key) }
    val announces = remember(cards, key) { cards.announces(key) }
    val leaving = face.stage == CardStage.LEAVING
    val shown by animateFloatAsState(if (leaving) 0f else 1f, tween(CARD_FADE), label = "Card")
    val measured = remember { Measured() }
    val density = LocalDensity.current
    rest.Settles()
    SideEffect(face.stage) {
        if (measured.stage != null) cards.turns(key)
        measured.stage = face.stage
    }
    DisposableEffect(cards, key) { onDispose { if (cards.writing == key) cards.writing = null } }
    Box(
        Modifier.fillMaxWidth()
            .onGloballyPositioned {
                val top = it.positionInWindow().y
                rest.placed(top, top + it.size.height, cards.scrolls())
                val grown = it.size.height - measured.height
                val bottomMoved = abs(top - measured.top + grown) >= 1
                if (measured.height > 0 && grown != 0 && bottomMoved)
                    cards.sized(key, grown, measured.top)
                measured.height = it.size.height
                measured.top = top
            }
            .graphicsLayer { alpha = shown }
            .heightIn(min = if (leaving) with(density) { measured.height.toDp() } else 0.dp)
            .padding(vertical = 8.dp)
            .testTag(key)
            .guarded(rest.guard)
            .semantics {
                contentDescription = face.heading()
                heading()
                isTraversalGroup = true
                if (announces) liveRegion = LiveRegionMode.Polite
            }
    ) {
        when (face.stage) {
            CardStage.DONE -> DoneCard(cards, face)
            else -> WaitingCard(cards, face, rest, named = row.leads)
        }
    }
}

private class Measured {
    var height = 0
    var top = 0f
    var stage: CardStage? = null
}

@Composable
private fun WaitingCard(cards: ChatCards, face: CardFace, rest: CardRest, named: Boolean) {
    if (face.ask != null) AskCard(cards, face, face.ask, rest, named)
    else RequestCard(cards, face, rest, named)
}

@Composable
private fun Head(cards: ChatCards, face: CardFace, named: Boolean) {
    val threads = LocalChatThreads.current
    val session = face.session
    if (face.thread == null) {
        if (session != null && face.request != null)
            SessionLineRow(session, face.title.orEmpty()) { cards.open(session) }
        return
    }
    if (!named && threads != null)
        ThreadLineRow(
            remember(face.thread) { ThreadLine("", face.thread, "") },
            threads,
            ThreadLead.ALONE,
            tag = "card-thread",
        )
    if (face.subagent && session != null)
        AskedBy(face.title.orEmpty(), session, { cards.open(session) }, Modifier)
}

@Composable
private fun RequestCard(cards: ChatCards, face: CardFace, rest: CardRest, named: Boolean) {
    val machine = cards.machine
    val key = face.place.key
    val session = face.session ?: return
    val epoch = cards.epoch
    val summary = face.request ?: return
    val connection = cards.connection
    val request =
        if (epoch == null) null
        else {
            val controls = remember(machine, session, epoch) { machine.composerFor(session, epoch) }
            if (face.waits) SideEffect { cards.hold(key, controls) }
            if (face.waits) requestBeside(controls, summary, connection) else controls.request
        }
    val row =
        remember(machine, face) {
            val directory = machine.shownDirectory()
            directory.session(session)?.let(directory::sessionRow)
        }
    val agent = row?.agentName(machine.agents) ?: "The agent"
    val ask = Ask(request?.takeIf { it.summary == summary }, connection, agent)
    val details = ask.details
    var last by remember { mutableStateOf<RequestDetails?>(null) }
    SideEffect {
        if (details != null) {
            last = details
            cards.book.learn(key, details)
        }
    }
    val asked = details ?: last ?: cards.book.known[key]
    SideEffect { rest.shows(Triple(face.stage, summary.id, asked != null)) }
    if (face.stage == CardStage.LATER)
        return LaterLine(asked?.brief() ?: requestHeading(summary.kind).first) {
            cards.putAway(face, false)
        }
    if (summary.kind == "secret" && ask.request != null && row != null) {
        val state by machine.link.state.collectAsState()
        key(ask.request) { SecretSheet(ask.request, state, agent, row.project, machine.name) }
    }
    val dispatch = remember(ask.request) { SecretDispatch() }
    DisposableEffect(dispatch) { onDispose(dispatch::dispose) }
    val live = ask.live
    Column(Modifier.fillMaxWidth()) {
        Head(cards, face, named)
        OpenCard(
            room = if (asked is RequestDetails.Approval) roomForApproval else roomForForm,
            known = asked != null,
            writing = cards.writing == key,
            title =
                if (asked.single != null) null
                else (asked?.let(::requestIcon) ?: ask.icon) to (asked?.title(agent) ?: ask.title),
            foot = {
                CardButtons(
                    if (face.thread == null) "Open session" else "Open thread",
                    { cards.open(session) },
                    if (live == null) null else ({ cards.putAway(face, true) }),
                )
            },
            buttons =
                if (live == null || details == null || request == null) null
                else
                    ({
                        val modifier = Modifier.whileWriting(cards, key)
                        if (details is RequestDetails.Approval)
                            Box(modifier) { ApprovalAnswer(details, request, live) }
                        else if (details !is RequestDetails.Questions)
                            Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                                RequestButtons(details, request, live, dispatch)
                            }
                        else if (details.single == null)
                            SendAnswers(
                                details,
                                request,
                                live,
                                Modifier.fillMaxWidth()
                                    .padding(horizontal = 12.dp)
                                    .padding(top = 8.dp),
                            )
                    }),
        ) {
            when {
                asked.single != null ->
                    SingleQuestion(
                        cards,
                        key,
                        asked as RequestDetails.Questions,
                        request,
                        live.takeIf { details != null },
                    )
                asked is RequestDetails.Questions ->
                    if (details != null && request != null)
                        Column(
                            Modifier.whileWriting(cards, key),
                            Arrangement.spacedBy(12.dp),
                        ) {
                            RequestBody(details, request)
                        }
                    else for (question in asked.questions) Revealed(question.text)
                asked != null && request != null -> RequestBody(asked, request)
                connection == null -> Explained("Waits for you")
                ask.read == null && request?.failure == null && !(request?.closed ?: false) ->
                    Text("Loading the request…")
            }
            (ask.read as? SessionResult.Failure)?.let { failed ->
                MessageLine(failed.message)
                if (failed.message != NEWER_REQUEST && live != null)
                    Action("Try again", "retry-request") { request?.retry(live) }
            }
            if (request?.sheet == null) request?.failure?.let { MessageLine(it) }
            if (rest.guard.covered) MessageLine(COVERED)
        }
    }
}

@Composable
private fun AskCard(
    cards: ChatCards,
    face: CardFace,
    ask: MissionAsk,
    rest: CardRest,
    named: Boolean,
) {
    SideEffect { rest.shows(face.stage) }
    if (face.stage == CardStage.LATER)
        return LaterLine(ask.text.oneLine()) { cards.putAway(face, false) }
    val key = face.place.key
    val live = cards.connection
    val desk = cards.desk
    val given = cards.answers[key]
    val enabled = live != null && face.waits && given?.pressed == null && !desk.busy
    val session = face.session
    Column(Modifier.fillMaxWidth()) {
        Head(cards, face, named)
        OpenCard(
            room = roomForForm,
            known = true,
            writing = cards.writing == key,
            title = null,
            foot = {
                CardButtons(
                    if (face.thread == null) "Open session" else "Open thread",
                    if (session == null || ask.look) null else ({ cards.open(session) }),
                    if (live == null) null else ({ cards.putAway(face, true) }),
                )
            },
            buttons = null,
        ) {
            ProvideRequestTitle(ask.text)
            Column {
                if (ask.look && session != null)
                    Action("Look", "ask-look-${ask.id}", look = Look.FILLED) { cards.open(session) }
                val choices =
                    if (ask.look && ask.choices.isEmpty()) listOf("Looks good") else ask.choices
                for ((index, choice) in choices.withIndex()) {
                    if (index > 0) HorizontalDivider()
                    val tag =
                        if (ask.choices.isEmpty()) "ask-good-${ask.id}"
                        else "ask-choice-${ask.id}-$index"
                    Choice(choice, null, tag, enabled, given?.pressed == choice) {
                        cards.answer(
                            ask,
                            if (ask.choices.isEmpty()) ask.approval else choice,
                            choice,
                        )
                    }
                }
                AskWords(
                    ask,
                    desk.threads.words,
                    enabled,
                    Modifier.whileWriting(cards, key).padding(top = 4.dp),
                ) {
                    cards.answer(ask, it, null)
                }
            }
            given?.failure?.let { MessageLine(it) }
            if (rest.guard.covered) MessageLine(COVERED)
        }
    }
}

@Composable
private fun ProvideRequestTitle(text: String) =
    Text(remember(text) { revealHidden(text) }, inlineContent = marks, style = requestTitle)

/**
 * The box of an open card. When the window has room, its middle scrolls and the [buttons] and the
 * [foot] stay in view. In a low window all of it scrolls with the chat.
 */
@Composable
private fun OpenCard(
    room: Dp,
    known: Boolean,
    writing: Boolean,
    title: Pair<ImageVector, String>?,
    foot: @Composable () -> Unit,
    buttons: (@Composable () -> Unit)?,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val most = LocalWindowInfo.current.containerDpSize.height * ROOM_FOR_REQUEST
    var low by remember(density) { mutableStateOf(touchTarget) }
    val place = remember { FixedPlace() }
    val fixed = place.of(known && most >= room + low, writing)
    val amber = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    Surface(
        Modifier.fillMaxWidth().then(if (fixed) Modifier.heightIn(max = most) else Modifier),
        boxShape,
        LocalLookColors.current.box,
        border = BorderStroke(requestEdge, requestEdgeColor),
    ) {
        OnBox {
            Column(Modifier.padding(top = 8.dp)) {
                if (title != null)
                    Row(
                        Modifier.padding(horizontal = cardSide, vertical = 8.dp),
                        Arrangement.spacedBy(12.dp),
                        Alignment.CenterVertically,
                    ) {
                        Icon(title.first, contentDescription = null, Modifier.size(20.dp), amber)
                        ProvideRequestTitle(title.second)
                    }
                val scroll = rememberScrollState()
                Column(
                    (if (fixed)
                            Modifier.weight(1f, fill = false)
                                .requestScrollBar(scroll, amber)
                                .verticalScroll(scroll)
                        else Modifier)
                        .fillMaxWidth()
                        .testTag("card-body")
                        .padding(start = cardSide, end = cardSide, top = 6.dp, bottom = 4.dp),
                    Arrangement.spacedBy(8.dp),
                ) {
                    content()
                }
                if (fixed && scroll.canScrollForward) HorizontalDivider()
                Column(Modifier.onSizeChanged { low = with(density) { it.height.toDp() } }) {
                    buttons?.invoke()
                    foot()
                }
            }
        }
    }
}

@Composable
private fun CardButtons(words: String, open: (() -> Unit)?, later: (() -> Unit)?) =
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp).padding(bottom = 4.dp),
        Arrangement.End,
    ) {
        if (open != null) QuietButton(words, "card-open", open)
        if (later != null) QuietButton("Later", "card-later", later)
    }

@Composable
private fun QuietButton(words: String, tag: String, press: () -> Unit) =
    TextButton(press, Modifier.heightIn(min = touchTarget).testTag(tag)) { Text(words) }

/** One answer in a row of its own, which a press gives. */
@Composable
private fun Choice(
    label: String,
    description: String?,
    tag: String,
    enabled: Boolean,
    sending: Boolean,
    choose: () -> Unit,
) {
    val words = remember(label) { revealHidden(label) }
    val more = remember(description) { description?.let(::revealHidden) }
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = touchTarget)
            .clip(MaterialTheme.shapes.small)
            .clickable(enabled, role = Role.Button, onClick = choose)
            .testTag(tag)
            .semantics(mergeDescendants = true) {
                contentDescription = listOfNotNull(words, more).joinToString("\n") { it.text }
                if (sending) stateDescription = "Sending the answer."
            }
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                words,
                Modifier.clearAndSetSemantics {},
                color = if (enabled || sending) colors.onSurface else colors.onSurfaceVariant,
                inlineContent = marks,
            )
            if (more != null)
                Text(
                    more,
                    Modifier.clearAndSetSemantics {},
                    color = colors.onSurfaceVariant,
                    inlineContent = marks,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
        if (sending) RunningMark(Modifier.testTag("sending"))
    }
}

/** One question, which a press on a choice answers. Without [live] nothing can be pressed. */
@Composable
private fun SingleQuestion(
    cards: ChatCards,
    key: String,
    asked: RequestDetails.Questions,
    request: PendingRequest?,
    live: Connected?,
) {
    val question = asked.questions.single()
    val response = request?.responses?.singleOrNull()
    var pressed by remember(request) { mutableStateOf<String?>(null) }
    val sending = pressed?.takeIf { request != null && (request.busy || request.closed) }
    val enabled = live != null && request?.busy == false && response != null
    question.header?.let { Explained(it) }
    ProvideRequestTitle(question.text)
    Column {
        for ((index, option) in question.options.withIndex()) {
            if (index > 0) HorizontalDivider()
            Choice(
                option.label,
                option.description,
                "pick-$index",
                enabled,
                sending == option.label,
            ) {
                if (request != null && live != null) {
                    pressed = option.label
                    request.pick(live, option.label)
                }
            }
        }
        if (!question.written) return@Column
        var wanted by rememberSaveable { mutableStateOf(false) }
        val writes = question.options.isEmpty() || wanted || response?.written?.empty == false
        if (question.options.isNotEmpty()) HorizontalDivider()
        if (!writes)
            return@Column Choice(
                "Write another answer",
                null,
                "write-answer",
                enabled,
                sending = false,
            ) {
                wanted = true
            }
        if (request == null || response == null || live == null) return@Column
        val focus = remember { FocusRequester() }
        LaunchedEffect(wanted) {
            if (wanted && response.written.empty) {
                withFrameNanos {}
                focus.requestFocus()
            }
        }
        val low = LocalWindowInfo.current.containerDpSize.height < lowForWriting
        val field: @Composable (Modifier) -> Unit = { modifier ->
            Column(modifier) {
                WrittenPart(
                    request,
                    question,
                    0,
                    response,
                    enabled && sending == null,
                    Modifier.focusRequester(focus),
                ) {
                    request.update(0, it)
                }
            }
        }
        val whole = Modifier.whileWriting(cards, key)
        if (low)
            Row(whole, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                field(Modifier.weight(1f))
                SendAnswers(asked, request, live)
            }
        else
            Column(whole) {
                field(Modifier)
                SendAnswers(asked, request, live, Modifier.align(Alignment.End))
            }
    }
}

/** Keeps all of this above the keyboard while the person writes in it. */
@Composable
private fun Modifier.whileWriting(cards: ChatCards, key: String): Modifier {
    val place = remember { BringIntoViewRequester() }
    var focused by remember { mutableStateOf(false) }
    var height by remember { mutableIntStateOf(0) }
    val keyboard = WindowInsets.ime
    val density = LocalDensity.current
    LaunchedEffect(focused) {
        if (!focused) return@LaunchedEffect
        snapshotFlow { Triple(cards.room(), keyboard.getBottom(density), height) }
            .collect {
                withFrameNanos {}
                place.bringIntoView()
            }
    }
    return onFocusChanged {
            focused = it.hasFocus
            if (focused) cards.writing = key else if (cards.writing == key) cards.writing = null
        }
        .onSizeChanged { height = it.height }
        .bringIntoViewRequester(place)
}

@Composable
private fun LaterLine(words: String, open: () -> Unit) {
    val name = remember(words) { revealHidden(words) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth()
            .clip(MaterialTheme.shapes.small)
            .clickable(role = Role.Button, onClick = open)
            .testTag("card-put-away")
            .clearAndSetSemantics {
                contentDescription = "Later: ${name.text}"
                stateDescription = false.words
                role = Role.Button
                onClick {
                    open()
                    true
                }
            }
            .heightIn(min = touchTarget),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Icon(LineIcons.clock, contentDescription = null, Modifier.size(18.dp), tint = muted)
        Text("Later", color = MaterialTheme.colorScheme.onSurface, style = quietText)
        Text(
            name,
            Modifier.weight(1f),
            color = muted,
            inlineContent = marks,
            maxLines = lineLimit,
            overflow = TextOverflow.Ellipsis,
            style = quietText,
        )
    }
}

/** What answers all questions, on one line. Null when they were closed without an answer. */
private fun ItemContent.Request.answerLine(): String? {
    if (outcome != RequestOutcome.ANSWERED) return null
    val given = answers.orEmpty()
    return if (given.size > 1) "${given.size} questions answered"
    else given.singleOrNull()?.words().orEmpty().joinToString().oneLine()
}

private fun QuestionAnswer.words() = chosen + listOfNotNull(written) + attachments.map { it.name }

/** A question that is over, on two lines that open to all of it. */
@Composable
private fun DoneCard(cards: ChatCards, face: CardFace) {
    val key = face.place.key
    val kept = face.kept ?: return
    val book = cards.book
    val record = book.records[key]
    LaunchedEffect(cards, kept, cards.connection, record == null) {
        if (record == null) cards.read(kept)
    }
    val opened = record != null && key in book.opened
    val name = (face.thread?.title ?: face.title).orEmpty()
    val question = ((record?.details ?: book.known[key])?.brief() ?: name).ifEmpty { "A question" }
    val answer = record?.answerLine()
    val asked = remember(question) { revealHidden(question) }
    val told = remember(record, answer) { revealHidden(answer ?: "Closed") }
    val heading = face.heading()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(
        Modifier.fillMaxWidth(),
        MaterialTheme.shapes.large,
        MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column {
            Column(
                Modifier.fillMaxWidth()
                    .then(
                        if (record == null) Modifier
                        else
                            Modifier.clickable(role = Role.Button) {
                                if (opened) book.opened -= key else book.opened += key
                            }
                    )
                    .testTag("card-done")
                    .clearAndSetSemantics {
                        contentDescription =
                            when {
                                record == null -> heading
                                answer == null -> "$heading: ${asked.text} Closed"
                                else -> "$heading: ${asked.text} Answered: ${told.text}"
                            }
                        if (record != null) {
                            stateDescription = opened.words
                            role = Role.Button
                            onClick {
                                if (opened) book.opened -= key else book.opened += key
                                true
                            }
                        }
                    }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    asked,
                    color = muted,
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = quietText,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val sign = if (answer == null) LineIcons.x else LineIcons.check
                    Icon(
                        sign,
                        contentDescription = null,
                        Modifier.size(16.dp).graphicsLayer {
                            alpha = if (record == null) 0f else 1f
                        },
                        tint = muted,
                    )
                    Text(
                        if (record == null) revealHidden("") else told,
                        inlineContent = marks,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = quietText,
                    )
                }
            }
            if (opened) WholeAnswer(cards, face, record)
        }
    }
}

@Composable
private fun WholeAnswer(cards: ChatCards, face: CardFace, record: ItemContent.Request) {
    val asked = record.details as? RequestDetails.Questions ?: return
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.fillMaxWidth().testTag("card-answers").padding(horizontal = 16.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        for ((index, question) in asked.questions.withIndex()) Column {
            val answer = record.answers?.getOrNull(index)
            question.header?.let { Explained(it) }
            ProvideRequestTitle(question.text)
            for (option in question.options) {
                val chosen = option.label in answer?.chosen.orEmpty()
                Row(
                    Modifier.padding(vertical = 6.dp).semantics(mergeDescendants = true) {
                        if (chosen) stateDescription = "Chosen"
                    },
                    Arrangement.spacedBy(8.dp),
                ) {
                    Box(Modifier.size(20.dp)) {
                        if (chosen)
                            Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp))
                    }
                    Column {
                        Revealed(option.label)
                        option.description?.let { Explained(it) }
                    }
                }
            }
            for (words in
                listOfNotNull(answer?.written) +
                    answer?.attachments.orEmpty().map { it.description() }) Row(
                Modifier.padding(vertical = 6.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    LineIcons.pencil,
                    contentDescription = null,
                    Modifier.size(20.dp),
                    tint = muted,
                )
                Revealed(words)
            }
        }
    }
    val session = face.session?.takeIf { cards.machine.shownDirectory().session(it) != null }
    CardButtons(
        if (face.thread == null) "Open session" else "Open thread",
        if (session == null) null else ({ cards.open(session) }),
        null,
    )
}
