package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.*
import androidx.compose.foundation.verticalScroll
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
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlinx.coroutines.launch

/** Which provider to sign in to, for an agent that works with several. */
@Composable
internal fun SignInStart(setups: AgentSetups, target: SetupView, review: SetupReview) {
    val offer = checkNotNull(review.signIn)
    if (!review.provider) {
        Action("Try again" + LocalSetupComputer.current, "setup-start", look = Look.FILLED) {
            setups.start(target, "") { true }
        }
        Action("Close", "setup-cancel", onClick = setups::back)
        return
    }
    Text("Which provider do you use${LocalSetupComputer.current}?")
    for (provider in offer.commonProviders) Action(
        provider.name.oneLine() + LocalSetupComputer.current,
        "setup-provider-${provider.id}",
        Modifier.fillMaxWidth(),
        look = Look.TONAL,
    ) {
        setups.start(target, provider.id, provider.apiKey) { true }
    }
    if (offer.apiKeys) {
        var choosing by remember { mutableStateOf(false) }
        Action("Another provider", "setup-others", Modifier.fillMaxWidth(), look = Look.TONAL) {
            choosing = true
            if (review.providers !is Success) setups.readProviders(review)
        }
        Action("Cancel", "setup-cancel", onClick = setups::back)
        if (choosing)
            ProviderSheet(setups, review, { setups.readProviders(review) }, { choosing = false }) {
                provider,
                apiKey ->
                choosing = false
                setups.start(target, provider, apiKey) { true }
            }
        return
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
            "Continue" + LocalSetupComputer.current,
            "setup-start",
            enabled = review.accepts(typed),
        ) {
            setups.start(target, typed) { input.text.toString() == typed }
        }
        Action("Cancel", "setup-cancel", onClick = setups::back)
    }
}

@Composable
private fun ProviderSheet(
    setups: AgentSetups,
    review: SetupReview,
    read: () -> Unit,
    close: () -> Unit,
    choose: (provider: String, apiKey: Boolean) -> Unit,
) {
    val search = rememberTextFieldState()
    var chosen by remember { mutableStateOf<SetupProvider?>(null) }
    var adding by remember { mutableStateOf(false) }
    if (adding) {
        AddService(setups, review, { adding = false }) { choose(it, true) }
        return
    }
    val both = chosen
    Sheet(both?.name?.oneLine() ?: "Choose a provider", close, tall = both == null) {
        if (both != null) {
            Option("Use an account", "provider-account", false) { choose(both.id, false) }
            Option("Use an API key", "provider-key", false) { choose(both.id, true) }
            return@Sheet
        }
        when (val providers = review.providers) {
            null -> LinearProgressIndicator(Modifier.fillMaxWidth().testTag("providers-loading"))
            is Failure ->
                Column(Modifier.padding(horizontal = 16.dp)) {
                    MessageLine(providers.message.oneLine() + LocalSetupComputer.current)
                    Action(
                        "Try again" + LocalSetupComputer.current,
                        "providers-again",
                        onClick = read,
                    )
                }
            is Success -> {
                if (review.signIn?.canAdd == true)
                    Action("Add model service", "provider-add") { adding = true }
                SheetSearch(search, "Search providers", "provider-search")
                val query = search.text.trim().toString()
                val rows =
                    remember(providers, query) {
                        providers.value
                            .filter {
                                (it.account || it.apiKey) &&
                                    (it.name.contains(query, true) || it.id.contains(query, true))
                            }
                            .sortedBy { it.name.lowercase() }
                    }
                if (rows.isEmpty()) Text("No provider found.", Modifier.padding(horizontal = 24.dp))
                LazyColumn(
                    Modifier.weight(1f, fill = false).testTag("providers"),
                    contentPadding = PaddingValues(bottom = 16.dp),
                ) {
                    items(rows, { it.id }) { row ->
                        Option(row.name.oneLine(), "provider-${row.id}", false) {
                            if (row.account && row.apiKey) chosen = row
                            else choose(row.id, row.apiKey)
                        }
                    }
                }
            }
        }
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
                    option.oneLine() + LocalSetupComputer.current,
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
        if (setups.stopping(id)) "Stopping…" else "Cancel" + LocalSetupComputer.current,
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
            "Continue" + LocalSetupComputer.current,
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
    DetailsToggle("Show details", "setup-details", open) { open = !open }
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
    target.problem?.let { MessageLine(it.oneLine() + LocalSetupComputer.current) }
}

@Composable
private fun AddService(
    setups: AgentSetups,
    review: SetupReview,
    close: () -> Unit,
    choose: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var id by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var models by remember { mutableStateOf("") }
    var api by remember { mutableStateOf(providerApiKinds.first()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    val config = ProviderConfig(id, url, api, models.split(',').map { it.trim() })
    Sheet("Add model service", close, tall = true) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            Caption(
                "Enter an HTTP or HTTPS address without credentials, a query or a fragment. You’ll enter the API key when signing in."
            )
            OutlinedTextField(
                id,
                { id = it },
                Modifier.fillMaxWidth().testTag("service-id"),
                label = { Text("Service ID") },
                enabled = !saving,
                singleLine = true,
            )
            OutlinedTextField(
                url,
                { url = it },
                Modifier.fillMaxWidth().testTag("service-url"),
                label = { Text("Base URL") },
                enabled = !saving,
                singleLine = true,
            )
            Text("API")
            for (kind in providerApiKinds) Option(kind, "service-$kind", api == kind) {
                if (!saving) api = kind
            }
            OutlinedTextField(
                models,
                { models = it },
                Modifier.fillMaxWidth().testTag("service-models"),
                label = { Text("Model IDs, separated by commas") },
                enabled = !saving,
                singleLine = true,
            )
            if (!config.valid && models.isNotEmpty())
                MessageLine("Check the service ID, address and up to 100 unique model IDs.")
            problem?.let { MessageLine(it) }
            Action("Continue", "service-save", enabled = !saving && config.valid && review.valid) {
                saving = true
                scope.launch {
                    problem = setups.addService(review, config)
                    saving = false
                    if (problem == null) choose(config.id)
                }
            }
            Action("Cancel", "service-cancel", enabled = !saving, onClick = close)
        }
    }
}
