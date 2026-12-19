package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.protocol.TitleApi
import io.github.wilsonwan.whaleshark.protocol.TitleApiState
import io.github.wilsonwan.whaleshark.protocol.TitleEndpoint
import kotlinx.coroutines.launch

private val presets =
    listOf(
        "OpenAI" to TitleEndpoint("openai", "https://api.openai.com/v1"),
        "Anthropic" to TitleEndpoint("anthropic", "https://api.anthropic.com/v1"),
        "OpenRouter" to TitleEndpoint("openai", "https://openrouter.ai/api/v1"),
        "Local" to TitleEndpoint("openai", "http://localhost:11434/v1"),
    )

@Composable
internal fun TitleConnectionSheet(
    sessions: MachineSessions,
    saved: TitleApi?,
    status: TitleApiState?,
    removed: Boolean,
    refresh: () -> Unit,
    close: () -> Unit,
) {
    val form = remember(sessions) { TitleConnection(sessions, saved) }
    val field = remember(form) { TextFieldState() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(form, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) field.eraseKey()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            field.eraseKey()
        }
    }
    val disconnected = form.reconnected
    LaunchedEffect(disconnected) { if (disconnected) field.eraseKey() }
    val scope = rememberCoroutineScope()
    val endpoint = form.endpoint
    val address = endpoint.address
    val addressValid = remember(address) { validTitleAddress(address) }
    val changed = endpoint != saved?.endpoint
    val keySet = status?.keySet == true
    val stored = keySet && !changed
    val entering = form.action == KeyChange.ENTER
    val removing = form.action == KeyChange.REMOVE
    val typed = entering && field.text.isNotBlank()
    val missing = endpoint.kind == "anthropic" && !(stored && !removing) && !typed
    val dirty = changed || form.model != saved.model || form.action != null
    val canSave =
        dirty &&
            addressValid &&
            form.validModel &&
            (!entering || typed) &&
            (!missing || removing || changed && keySet)
    val ready = !form.busy && !disconnected && status != null
    val unlocked = ready && form.confirm == null
    fun dismiss() {
        if (form.busy) return
        field.eraseKey()
        close()
    }
    fun save() {
        scope.launch {
            form.save(saved, keySet, field, refresh) {
                field.eraseKey()
                close()
            }
        }
    }
    Sheet("Model API on ${sessions.name}", ::dismiss, tall = true, secure = entering) {
        val focus = LocalFocusManager.current
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Caption(
                "When Model API is the title writer, session text for titles, branch names, pull request text and dictation clean-up is sent to the address below."
            )
            Text("Kind", style = MaterialTheme.typography.titleSmall)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((kind, label) in
                    listOf("openai" to "OpenAI-compatible", "anthropic" to "Anthropic")) {
                    ChoiceChip(label, "api-kind-$kind", endpoint.kind == kind, unlocked) {
                        form.changeEndpoint(endpoint.copy(kind = kind), field)
                    }
                }
            }
            OutlinedTextField(
                value = address,
                onValueChange = { form.changeEndpoint(endpoint.copy(address = it), field) },
                modifier = Modifier.fillMaxWidth().testTag("api-address"),
                label = { Text("Address") },
                placeholder = { Text("Base URL including the version") },
                enabled = unlocked,
                maxLines = 3,
                isError = address.isNotEmpty() && !addressValid,
                keyboardOptions =
                    KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
            )
            if (address.isNotEmpty() && !addressValid)
                MessageLine(
                    if (address.length > 2048) "Use at most 2,048 characters."
                    else
                        "Use HTTPS (or HTTP on loopback) without credentials, a query or a fragment."
                )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for ((name, preset) in presets) Action(
                    name,
                    "api-fill-$name",
                    enabled = unlocked,
                    look = Look.TONAL,
                ) {
                    form.changeEndpoint(preset, field)
                }
            }
            Text(
                if (stored && !removing) "Key set" else "Key not set",
                style = MaterialTheme.typography.titleSmall,
            )
            if (missing) MessageLine("Anthropic needs a key.")
            if (removed) Caption(KEY_REMOVED)
            Caption(
                (if (endpoint.kind == "anthropic") "Required for Anthropic."
                else "Some providers need a key. Local servers often do not.") +
                    " Stored on ${sessions.name}."
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (form.action != null)
                    Action("Undo", "api-undo", enabled = unlocked) { form.changeKey(null, field) }
                else {
                    Action(
                        if (stored) "Replace key" else "Add key",
                        "api-enter",
                        enabled = unlocked && addressValid,
                    ) {
                        form.changeKey(KeyChange.ENTER, field)
                    }
                    if (stored)
                        Action("Remove key", "api-remove-key", enabled = unlocked) {
                            form.changeKey(KeyChange.REMOVE, field)
                        }
                }
                Action("Check", "api-check", enabled = unlocked && addressValid) {
                    focus.clearFocus()
                    scope.launch { form.check(field) }
                }
            }
            if (removing) Caption("Save to remove the key.")
            if (entering) {
                ProtectPrivateInput()
                Caption("Check tries the key without saving it.")
                OutlinedSecureTextField(
                    state = field,
                    modifier = Modifier.fillMaxWidth().testTag("api-key"),
                    enabled = unlocked,
                    label = { Text("API key") },
                    textObfuscationMode = TextObfuscationMode.Hidden,
                    keyboardOptions =
                        KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                        ),
                    inputTransformation = { form.invalidateCheck() },
                )
            }
            val count = form.models?.size
            Caption(
                when {
                    form.checking -> "Checking…"
                    count == null -> "Check to list models."
                    count == 1 -> "Connection checked. 1 model found."
                    else -> "Connection checked. $count models found."
                }
            )
            val problem = form.failure ?: if (disconnected) CONNECTION_CHANGED else null
            if (problem != null && !(missing && problem == "Anthropic needs a key."))
                MessageLine(problem)
            ModelField(form, unlocked)
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Cancel", "api-cancel", enabled = !form.busy, onClick = ::dismiss)
                Action(
                    if (form.saving) "Saving…" else "Save",
                    "api-save",
                    enabled = unlocked && canSave,
                    look = Look.FILLED,
                ) {
                    focus.clearFocus()
                    save()
                }
            }
            if (saved != null)
                Action("Remove connection…", "api-delete", enabled = unlocked, look = Look.DANGER) {
                    form.confirm = Confirmation.DELETE
                }
        }
        form.confirm?.let { confirmation ->
            val delete = confirmation == Confirmation.DELETE
            AlertDialog(
                onDismissRequest = { form.confirm = null },
                title = { Text(if (delete) "Remove this connection?" else "Save changes?") },
                text = {
                    Text(
                        if (delete) "This also deletes its key on ${sessions.name}."
                        else
                            "Changing the kind or address deletes the saved key on ${sessions.name}." +
                                if (missing) " Anthropic cannot write titles without a key." else ""
                    )
                },
                confirmButton = {
                    Action(
                        if (delete) "Remove connection" else "Save changes",
                        "api-confirm",
                        enabled = ready && (delete || canSave),
                        look = Look.DANGER,
                        onClick = ::save,
                    )
                },
                dismissButton = { Action("Cancel", "api-back") { form.confirm = null } },
            )
        }
    }
}

@Composable
private fun ModelField(form: TitleConnection, enabled: Boolean) {
    val models = form.models
    var selected by remember(models) { mutableStateOf(false) }
    val invalid = form.model.isNotEmpty() && !form.validModel
    OutlinedTextField(
        value = form.model,
        onValueChange = {
            form.model = it
            selected = false
        },
        modifier = Modifier.fillMaxWidth().testTag("api-model"),
        label = { Text("Model") },
        placeholder = {
            Text(
                if (models.isNullOrEmpty()) "Enter a model ID"
                else "Search models or enter a model ID"
            )
        },
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
        enabled = enabled,
        isError = invalid,
        maxLines = 3,
    )
    if (invalid) MessageLine("Use 1 to 256 characters without spaces or control characters.")
    if (!selected && !models.isNullOrEmpty()) {
        val matching =
            remember(models, form.model) {
                models
                    .asSequence()
                    .filter { it.contains(form.model, ignoreCase = true) }
                    .take(100)
                    .toList()
            }
        Column(Modifier.heightIn(max = 192.dp).verticalScroll(rememberScrollState())) {
            for (id in matching) Option(id, "api-model-$id", form.model == id, enabled = enabled) {
                form.model = id
                selected = true
            }
        }
    }
}
