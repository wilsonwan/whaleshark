package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun RequestPanel(request: PendingRequest?, connection: Connected?, modifier: Modifier) {
    val announcement =
        when (request?.summary?.kind) {
            "secret" -> "Secret requested"
            "approval" -> "Approval needed"
            "question" -> "Question from the agent"
            "trust" -> "Trust needed"
            else -> "The agent needs you"
        }
    val announce = remember(request) { request?.announced != true }
    SideEffect { request?.announced = true }
    Column(
        modifier
            .fillMaxWidth()
            .testTag("request")
            .semantics {
                contentDescription = "Request from the agent"
                isTraversalGroup = true
            }
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            announcement,
            Modifier.focusable().semantics {
                heading()
                if (announce) liveRegion = LiveRegionMode.Polite
            },
            style = MaterialTheme.typography.titleMedium,
        )
        if (request == null) Text(NEWER_REQUEST)
        else {
            if (connection != null && !request.closed) {
                when (val read = request.details(connection)) {
                    null -> if (request.failure == null) Text("Loading the request…")
                    is SessionResult.Failure -> {
                        MessageLine(read.message)
                        if (read.message != NEWER_REQUEST)
                            Action("Try again", "retry-request") { request.retry(connection) }
                    }
                    is SessionResult.Success -> {
                        RequestForm(read.value, request, connection)
                        if (request.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                }
            }
            if (request.sheet == null) request.failure?.let { MessageLine(it) }
        }
    }
}

@Composable
private fun RequestForm(details: RequestDetails, request: PendingRequest, connection: Connected) {
    val enabled = !request.busy
    fun submit(answer: Answer) = request.answer(connection, answer)
    when (details) {
        is RequestDetails.Secret -> {
            val dispatch = remember(request) { SecretDispatch() }
            DisposableEffect(dispatch) { onDispose { dispatch.dispose() } }
            Revealed(details.label)
            details.reason?.let { Revealed(it) }
            Text("The agent gets the value. This app does not keep it.")
            Action("Give the secret", "give-secret", enabled) { request.show(connection, details) }
            Action("Decline", "decline-secret", enabled) {
                request.secret(connection, details, dispatch, null)
            }
        }
        is RequestDetails.Approval -> {
            Revealed(details.heading())
            details.reason?.let {
                Text(
                    remember(it) { revealHidden(it) },
                    inlineContent = marks,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            RequestSubject(details.subject)
            for ((index, choice) in details.choices.withIndex()) {
                val text = remember(choice) { revealHidden(choice.label) }
                val ambiguous =
                    details.choices.any {
                        it.label == choice.label && it.allows != choice.allows
                    }
                TextButton(
                    onClick = { submit(Answer.Approval(choice.id)) },
                    enabled = enabled,
                    modifier =
                        Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("choice-$index")
                            .semantics {
                                contentDescription =
                                    when {
                                        !ambiguous -> text.text
                                        choice.allows -> "${text.text}, allows"
                                        else -> "${text.text}, denies"
                                    }
                                if (!choice.allows) traversalIndex = 1f
                            },
                    colors =
                        ButtonDefaults.textButtonColors(
                            contentColor =
                                if (choice.allows) MaterialTheme.colorScheme.primary
                                else MaterialTheme.colorScheme.error
                        ),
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
            Text("Trust this folder?")
            Revealed(details.folder)
            details.why?.let { Revealed(it) }
            Action("Trust", "trust-folder", enabled) { submit(Answer.Trust(true)) }
            Action("Don't trust", "refuse-folder", enabled) { submit(Answer.Trust(false)) }
        }
        is RequestDetails.Questions -> {
            val responses = request.responses
            details.questions.forEachIndexed { index, question ->
                QuestionGroup(question, index, responses[index], enabled) {
                    request.update(index, it)
                }
            }
            val answer = Answer.Questions(responses.map { it.answer() })
            val disabled =
                when {
                    !enabled -> "Sending the answer."
                    responses.any { it.written.attempted != null } ->
                        "Correct the answers over the limit."
                    !answer.matches(details) -> "Answer every question."
                    else -> null
                }
            Button(
                onClick = { submit(answer) },
                enabled = disabled == null,
                modifier =
                    Modifier.heightIn(min = 48.dp).testTag("send-answer").semantics {
                        if (disabled != null) stateDescription = disabled
                    },
            ) {
                Text("Send answer")
            }
            Action("Dismiss", "dismiss-request", enabled) { submit(Answer.Dismiss) }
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
        question.header?.let { Revealed(it) }
        Text(title, inlineContent = marks)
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
                Column(Modifier.padding(start = 8.dp)) {
                    Text(
                        label,
                        Modifier.clearAndSetSemantics { text = label },
                        inlineContent = marks,
                    )
                    description?.let {
                        Text(it, Modifier.clearAndSetSemantics { text = it }, inlineContent = marks)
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
