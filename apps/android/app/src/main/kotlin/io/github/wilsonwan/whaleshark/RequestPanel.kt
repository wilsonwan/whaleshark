package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private const val MOST_FIXED_BUTTONS = 4
private val roomForFixedButtons = 300.dp
private val roomForLargerText = 100.dp

private val RequestDetails.buttons
    get() = if (this is RequestDetails.Approval) choices.size else 2

@Composable
internal fun RequestPanel(request: PendingRequest?, connection: Connected?, room: Dp) {
    val (announcement, icon) =
        when (request?.summary?.kind) {
            "secret" -> "Secret requested" to LineIcons.keyRound
            "approval" -> "Approval needed" to LineIcons.shieldQuestion
            "question" -> "Question from the agent" to LineIcons.messagesSquare
            "trust" -> "Trust needed" to LineIcons.folder
            else -> "The agent needs you" to LineIcons.circleAlert
        }
    val announce = remember(request) { request?.announced != true }
    SideEffect { request?.announced = true }
    val live = connection?.takeIf { request?.closed == false }
    val read = if (live == null) null else request?.details(live)
    val details = (read as? SessionResult.Success)?.value
    val dispatch = remember(request) { SecretDispatch() }
    DisposableEffect(dispatch) { onDispose { dispatch.dispose() } }
    val fixed =
        details != null &&
            details.buttons <= MOST_FIXED_BUTTONS &&
            room >= roomForFixedButtons + roomForLargerText * (LocalDensity.current.fontScale - 1)
    @Composable
    fun Buttons() {
        if (request != null && live != null && details != null)
            Column(Modifier.fillMaxWidth()) { RequestButtons(details, request, live, dispatch) }
    }
    Surface(
        Modifier.fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .heightIn(max = room)
            .testTag("request")
            .semantics {
                contentDescription = "Request from the agent"
                isTraversalGroup = true
            },
        MaterialTheme.shapes.large,
        MaterialTheme.colorScheme.surfaceContainerLowest,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shadowElevation = 2.dp,
    ) {
        Column {
            val scroll = rememberScrollState()
            Column(
                Modifier.weight(1f, fill = false)
                    .verticalScroll(scroll)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                val color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(icon, contentDescription = null, Modifier.size(18.dp), tint = color)
                    Text(
                        announcement,
                        Modifier.focusable().semantics {
                            heading()
                            if (announce) liveRegion = LiveRegionMode.Polite
                        },
                        color = color,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
                if (request == null) Text(NEWER_REQUEST)
                else if (live != null) {
                    if (read == null && request.failure == null) Text("Loading the request…")
                    if (read is SessionResult.Failure) {
                        MessageLine(read.message)
                        if (read.message != NEWER_REQUEST)
                            Action("Try again", "retry-request") { request.retry(live) }
                    }
                    if (details != null) RequestBody(details, request)
                }
                if (!fixed) Buttons()
                if (request?.sheet == null) request?.failure?.let { MessageLine(it) }
            }
            if (request?.busy == true && details != null)
                LinearProgressIndicator(Modifier.fillMaxWidth())
            if (fixed) {
                if (scroll.canScrollForward) HorizontalDivider()
                Box(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp)) { Buttons() }
            }
        }
    }
}

@Composable
private fun Asked(text: String) =
    ProvideTextStyle(MaterialTheme.typography.titleMedium) { Revealed(text) }

@Composable
private fun Explained(text: String) =
    Text(
        remember(text) { revealHidden(text) },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun RequestBody(details: RequestDetails, request: PendingRequest) {
    when (details) {
        is RequestDetails.Secret -> {
            Asked(details.label)
            details.reason?.let { Explained(it) }
            Explained("The agent gets the value. This app does not keep it.")
        }
        is RequestDetails.Approval -> {
            Asked(details.heading())
            details.reason?.let { Explained(it) }
            RequestSubject(details.subject)
        }
        is RequestDetails.Trust -> {
            Asked("Trust this folder?")
            Wrapped(details.folder)
            details.why?.let { Explained(it) }
        }
        is RequestDetails.Questions ->
            details.questions.forEachIndexed { index, question ->
                QuestionGroup(question, index, request.responses[index], !request.busy) {
                    request.update(index, it)
                }
            }
    }
}

@Composable
private fun RequestButtons(
    details: RequestDetails,
    request: PendingRequest,
    connection: Connected,
    dispatch: SecretDispatch,
) {
    val enabled = !request.busy
    val wide = Modifier.fillMaxWidth()
    fun submit(answer: Answer) = request.answer(connection, answer)
    when (details) {
        is RequestDetails.Secret -> {
            Action(
                "Give the secret",
                "give-secret",
                enabled = enabled,
                look = Look.FILLED,
                modifier = wide,
            ) {
                request.show(connection, details)
            }
            Action("Decline", "decline-secret", enabled = enabled, modifier = wide) {
                request.secret(connection, details, dispatch, null)
            }
        }
        is RequestDetails.Approval -> {
            val first = details.choices.indexOfFirst { it.allows }
            for ((index, choice) in details.choices.withIndex()) {
                val text = remember(choice) { revealHidden(choice.label) }
                val ambiguous =
                    details.choices.any {
                        it.label == choice.label && it.allows != choice.allows
                    }
                Action(
                    "choice-$index",
                    enabled = enabled,
                    look =
                        when {
                            index == first -> Look.FILLED
                            choice.allows -> Look.OUTLINED
                            else -> Look.DANGER
                        },
                    modifier =
                        wide.semantics {
                            contentDescription =
                                when {
                                    !ambiguous -> text.text
                                    choice.allows -> "${text.text}, allows"
                                    else -> "${text.text}, denies"
                                }
                            if (!choice.allows) traversalIndex = 1f
                        },
                    onClick = { submit(Answer.Approval(choice.id)) },
                ) {
                    Text(
                        text,
                        Modifier.clearAndSetSemantics { this.text = text },
                        inlineContent = marks,
                    )
                }
            }
        }
        is RequestDetails.Trust -> {
            Action(
                "Trust",
                "trust-folder",
                enabled = enabled,
                look = Look.FILLED,
                modifier = wide,
            ) {
                submit(Answer.Trust(true))
            }
            Action(
                "Don't trust",
                "refuse-folder",
                enabled = enabled,
                look = Look.DANGER,
                modifier = wide,
            ) {
                submit(Answer.Trust(false))
            }
        }
        is RequestDetails.Questions -> {
            val responses = request.responses
            val answer = Answer.Questions(responses.map { it.answer() })
            val disabled =
                when {
                    !enabled -> "Sending the answer."
                    responses.any { it.written.attempted != null } ->
                        "Correct the answers over the limit."
                    !answer.matches(details) -> "Answer every question."
                    else -> null
                }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action(
                    "Dismiss",
                    "dismiss-request",
                    enabled = enabled,
                    modifier = Modifier.weight(1f),
                ) {
                    submit(Answer.Dismiss)
                }
                Action(
                    "Send answer",
                    "send-answer",
                    enabled = disabled == null,
                    look = Look.FILLED,
                    modifier =
                        Modifier.weight(1f).semantics {
                            if (disabled != null) stateDescription = disabled
                        },
                ) {
                    submit(answer)
                }
            }
        }
    }
}

@Composable
private fun QuestionGroup(
    question: Question,
    index: Int,
    response: Response,
    enabled: Boolean,
    update: ((Response) -> Response) -> Unit,
) {
    val title = remember(question) { revealHidden(question.text) }
    Column(
        Modifier.fillMaxWidth()
            .testTag("question-$index")
            .semantics {
                contentDescription = title.text
                isTraversalGroup = true
            }
            .then(if (question.multiple) Modifier else Modifier.selectableGroup())
    ) {
        question.header?.let { Explained(it) }
        Text(
            title,
            Modifier.padding(bottom = 4.dp),
            inlineContent = marks,
            style = MaterialTheme.typography.titleMedium,
        )
        for ((i, option) in question.options.withIndex()) {
            val selected = option.label in response.selected
            val label = remember(option) { revealHidden(option.label) }
            val description = remember(option) { option.description?.let(::revealHidden) }
            val choose = { update { it.choose(option.label, question.multiple) } }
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
                            listOfNotNull(label, description).joinToString("\n") { it.text }
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (question.multiple) Checkbox(selected, null, enabled = enabled)
                else RadioButton(selected, null, enabled = enabled)
                Column(Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
                    Text(
                        label,
                        Modifier.clearAndSetSemantics { text = label },
                        inlineContent = marks,
                    )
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
            DraftField(
                response.written,
                "Your answer",
                "written-$index",
                Modifier.fillMaxWidth(),
                enabled,
            ) { text ->
                update { it.write(text, question.multiple) }
            }
            response.written.warning("Answers", ProtocolLimits.MAX_WRITTEN_LENGTH)?.let {
                MessageLine(it)
            }
        }
    }
}
