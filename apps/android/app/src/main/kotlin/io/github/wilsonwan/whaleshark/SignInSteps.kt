package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Which provider to sign in to, for an agent that works with several. */
@Composable
internal fun SignInStart(setups: AgentSetups, target: SetupView, review: SetupReview) {
    val offer = checkNotNull(review.signIn)
    if (!review.provider) {
        Action("Try again", "setup-start", look = Look.FILLED) {
            setups.start(target, "") { true }
        }
        Action("Close", "setup-cancel", onClick = setups::back)
        return
    }
    Text("Which provider do you use?")
    for (provider in offer.commonProviders) Action(
        provider.name.oneLine(),
        "setup-provider-${provider.id}",
        Modifier.fillMaxWidth(),
        look = Look.TONAL,
    ) {
        setups.start(target, provider.id, provider.apiKey) { true }
    }
    val input = remember { TextFieldState() }
    val typed = input.text.toString()
    var refused by remember { mutableStateOf(false) }
    OutlinedTextField(
        state = input,
        label = { Text("Another provider") },
        placeholder = { Text("Its ID, such as mistral") },
        modifier = Modifier.fillMaxWidth().testTag("setup-provider"),
        keyboardOptions =
            KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false),
        lineLimits = TextFieldLineLimits.SingleLine,
        inputTransformation = keeping(::validProvider) { refused = it },
        isError = refused,
    )
    if (refused) Text(INVALID_ENTRY)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action(
            if (offer.apiKeys) "Use an account" else "Continue",
            "setup-start",
            enabled = review.accepts(typed),
        ) {
            setups.start(target, typed) { input.text.toString() == typed }
        }
        if (offer.apiKeys)
            Action("Use an API key", "setup-start-key", enabled = review.accepts(typed)) {
                setups.start(target, typed, apiKey = true) { input.text.toString() == typed }
            }
        Action("Cancel", "setup-cancel", onClick = setups::back)
    }
}

/** A sign-in that this phone started, as the few things a person has to do. */
@Composable
internal fun SignInSteps(setups: AgentSetups, target: SetupView, id: String, agent: String) {
    val tail = setups.tail(id)
    val step = tail?.step
    val link = tail?.link
    step?.code?.let { Code(it) }
    if (link != null)
        OpenPage(link, "Open the sign-in page", "setup-link", Look.FILLED) {
            setups.view === target && setups.owns(id) && setups.tail(id)?.link == link
        }
    when (val ask = step?.ask) {
        is SetupAsk.Line -> key(ask.question) { LineField(setups, target, id, ask, link == null) }
        is SetupAsk.Choice -> {
            Text(ask.question.oneLine())
            ask.options.forEachIndexed { at, option ->
                Action(
                    option.oneLine(),
                    "setup-choice-$at",
                    Modifier.fillMaxWidth(),
                    enabled = !setups.sending(id),
                    look = Look.TONAL,
                ) {
                    setups.choose(target, id, at, step.step)
                }
            }
        }
        SetupAsk.Unknown -> Text("$agent asks for something else. Answer it in the details.")
        null -> Waiting(if (link == null) "One moment…" else "Waiting for you to sign in…")
    }
    Details(setups, target, id, agent)
    Action(
        if (setups.stopping(id)) "Stopping…" else "Cancel",
        "setup-stop",
        enabled = !setups.stopping(id),
    ) {
        setups.stop(target, id)
    }
    ConfirmStop(setups, target, id)
}

@Composable
private fun Code(code: String) {
    Text("Enter this code on the page:")
    Row(
        Modifier.fillMaxWidth(),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            code.oneLine(),
            Modifier.weight(1f).testTag("setup-code"),
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.headlineSmall,
        )
        CopyButton("Copy", "setup-copy", code)
    }
}

@Composable
private fun Waiting(words: String) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(Modifier.size(14.dp), color = muted, strokeWidth = 2.dp)
        Text(words, color = muted)
    }
}

@Composable
private fun LineField(
    setups: AgentSetups,
    target: SetupView,
    id: String,
    ask: SetupAsk.Line,
    first: Boolean,
) {
    var input by remember { mutableStateOf(TextFieldState()) }
    var visible by remember { mutableStateOf(false) }
    var refused by remember(input) { mutableStateOf(false) }
    val hidden = ask.secret || target.apiKey
    val line = input.text.toString()
    Text(ask.question.oneLine())
    PasswordField(
        input,
        if (hidden) "Type or paste it here" else "Your answer",
        Modifier.heightIn(min = 48.dp).testTag("setup-line"),
        visible = visible || !hidden,
        isError = refused,
        inputTransformation = keeping(::validSetupInput) { refused = it },
    )
    if (refused) Text(INVALID_ENTRY)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action(
            "Continue",
            "setup-continue",
            enabled =
                !setups.sending(id) && if (line.isEmpty()) ask.optional else validSetupInput(line),
            look = if (first) Look.FILLED else Look.OUTLINED,
        ) {
            input.clearText()
            input = TextFieldState()
            visible = false
            if (line.isEmpty()) setups.send(target, id, SetupKey.ENTER)
            else setups.send(target, id, line)
        }
        if (hidden)
            Action(if (visible) "Hide" else "Show", "setup-line-show") { visible = !visible }
    }
}

@Composable
private fun Details(setups: AgentSetups, target: SetupView, id: String, agent: String) {
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier.heightIn(min = touchTarget)
            .clickable(role = Role.Button) { open = !open }
            .testTag("setup-details")
            .semantics { stateDescription = if (open) "Open" else "Closed" },
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(
            if (open) LineIcons.chevronDown else LineIcons.chevronRight,
            contentDescription = null,
            Modifier.size(18.dp),
            tint = muted,
        )
        Text("Show details", color = muted, style = MaterialTheme.typography.bodyMedium)
    }
    if (!open) return
    setups.tail(id)?.let { SetupOutput(it.text) }
    SetupInput(setups, target, id, agent, guided = true)
}

@Composable
internal fun SignInFailed(target: SetupView, run: SetupRun, agent: String) {
    Text(
        when {
            run.state == SetupState.TIMED_OUT -> "Signing in to $agent took too long."
            run.state == SetupState.SUCCEEDED ->
                "$agent finished its sign-in, but it is not ready: ${run.check?.status()?.words}."
            else -> "Signing in to $agent did not work."
        }
    )
    if (target.apiKey) Text("Check the provider and the key.")
    target.problem?.let { MessageLine(it.oneLine()) }
}
