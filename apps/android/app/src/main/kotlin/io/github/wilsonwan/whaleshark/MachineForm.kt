package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.MAX_ADDRESSES
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val formSaver =
    listSaver<Form, String>(
        save = {
            listOf(it.name, it.user) +
                it.endpoints.flatMap { field -> listOf(field.host, field.port) }
        },
        restore = {
            Form(it[0], it[1], it.drop(2).chunked(2).map { pair -> Endpoint(pair[0], pair[1]) })
        },
    )

@Composable
private fun Field(
    label: String,
    tag: String,
    value: String,
    error: FieldError?,
    hint: String? = null,
    update: (String) -> Unit,
) {
    var edited by rememberSaveable { mutableStateOf(false) }
    val message = error?.takeIf { it.field == tag && (edited || value.isNotEmpty()) }?.message
    OutlinedTextField(
        value,
        {
            if (it.length <= MAX_CODE_BYTES) {
                edited = true
                update(it)
            }
        },
        Modifier.fillMaxWidth().testTag(tag),
        singleLine = true,
        label = { Text(label) },
        isError = message != null,
        supportingText = (message ?: hint)?.let { { Text(it) } },
    )
}

private fun warning(address: Address) =
    "Forget the host key of ${address.host}? Only do this if you know the key of the computer changed, for example after a reinstall. Otherwise someone may be intercepting the connection."

private fun removalText(machine: Machine?) =
    if (machine?.serverId == null) "Remove ${machine?.name} and its saved host keys?"
    else
        "Remove ${machine.name} from this phone? This phone still remembers its host key, so that you can connect again."

private sealed interface PastedCode {
    class Rejected(val message: String) : PastedCode

    class AsksToLetIn(val code: Pairing) : PastedCode

    class StaysOnPage(val form: Form) : PastedCode
}

private fun pastedCode(text: String, saved: List<MachineEntry>): PastedCode {
    if (!text.fits(MAX_CODE_BYTES)) return PastedCode.Rejected(oversizedMessage(text))
    val read = runCatching { readCode(text) }
    val code = read.getOrNull()
    if (code?.once != null) {
        if (saved.size < MAX_MACHINES || code.form.duplicate(saved) != null)
            return PastedCode.AsksToLetIn(code)
        code.once.forget()
        return PastedCode.Rejected(FULL)
    }
    if (text.lineSequence().any { it.startsWith("once ") })
        return PastedCode.Rejected(read.exceptionOrNull()?.message ?: NOT_PAIRING)
    return PastedCode.StaysOnPage(code?.form ?: Form())
}

private fun ListedComputer.formByHand() = form(reachedAt().take(1))

/** The form for the computer [id] of the person's list, whose key must be one on that list. */
@Composable
internal fun ListedForm(
    id: String,
    shell: Shell,
    all: List<Machine>,
    back: (() -> Unit)?,
    open: (MachineEntry) -> Unit,
) {
    val app = LocalContext.current.applicationContext as WhalesharkApp
    val entries by app.others.entries.collectAsState()
    var found by retain { mutableStateOf<ListedComputer?>(null) }
    val listed = found ?: entries.find { it.id == id }
    SideEffect { found = listed }
    if (listed != null) MachineForm(shell, all, null, back, open, listed = listed, onEdited = {})
    else
        Page("Add a connection", back) {
            Quiet(LineIcons.server, "This computer is no longer on your list.")
        }
}

@Composable
internal fun MachineForm(
    shell: Shell,
    all: List<Machine>,
    machine: Machine?,
    back: (() -> Unit)?,
    open: (MachineEntry) -> Unit,
    scan: Boolean = false,
    listed: ListedComputer? = null,
    onEdited: () -> Unit,
) {
    val old = machine?.entry
    val adding = old == null
    val addState by shell.addState.collectAsState()
    val full = adding && all.size >= MAX_MACHINES
    val scope = rememberCoroutineScope()
    var form by
        rememberSaveable(stateSaver = formSaver) {
            mutableStateOf(old?.let(::Form) ?: listed?.formByHand() ?: Form())
        }
    var text by rememberSaveable { mutableStateOf("") }
    var rejected by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var dialog by rememberSaveable { mutableStateOf<String?>(null) }
    var known by remember { mutableStateOf<Map<Address, HostKey>?>(null) }
    LaunchedEffect(old) {
        if (old != null)
            try {
                known = shell.pins(old)
            } catch (_: Exception) {
                error = "Could not read host keys."
            }
    }
    var scanning by rememberSaveable { mutableStateOf(scan) }
    val request by shell.lettingIn.request.collectAsState()
    val asking = request
    if (adding && asking != null) {
        LetInPage(asking, shell.lettingIn::proceed, shell.lettingIn::stop) {
            scanning = true
            shell.lettingIn.stop()
        }
        return
    }
    val parsed = remember(text) { if (text.isEmpty()) null else runCatching { readCode(text) } }
    val code = parsed?.getOrNull()
    val duplicate = if (code != null) form.duplicate(all.map { it.entry }) else null
    val invalid = form.error()
    val canSave =
        !full &&
            !busy &&
            addState == AddState.Idle &&
            rejected == null &&
            duplicate == null &&
            invalid == null &&
            (text.isEmpty() || code != null) &&
            (adding || known != null)
    fun paste(value: String) {
        val pasted = pastedCode(value, all.map { it.entry })
        rejected = (pasted as? PastedCode.Rejected)?.message
        text = if (pasted is PastedCode.StaysOnPage) value else ""
        form = (pasted as? PastedCode.StaysOnPage)?.form ?: Form()
        error = null
        if (pasted is PastedCode.AsksToLetIn) {
            scanning = false
            shell.lettingIn.start(pasted.code)
        }
    }
    fun change(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        dialog = null
        scope.launch {
            try {
                action()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = SAVE_FAILED
            } finally {
                busy = false
            }
        }
    }
    fun save(remove: Boolean = false, confirmed: Map<Address, HostKey> = emptyMap()) {
        if (old == null) {
            shell.add(form, code?.pins.orEmpty(), listed = listed)
            return
        }
        val edited = if (remove) null else form
        change {
            val confirmation = shell.edit(old, edited, confirmed)
            if (confirmation == null) {
                if (!remove) onEdited()
            } else {
                known = confirmation.pins
                dialog = "addresses"
            }
        }
    }
    val removed =
        known.orEmpty().keys.filter { key ->
            form.endpoints.none { it.validHost && it.validPort && it.address().same(key) }
        }
    Page(if (adding) "Add a connection" else "Connection settings", back) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (full) Text(FULL)
            if (listed != null)
                Text(
                    "The address of ${listed.name} comes from your list. Next, compare the fingerprint that it shows with the one on ${listed.name} itself."
                )
            if (adding && listed == null) {
                Scanner(scanning, ::paste)
                OutlinedTextField(
                    text,
                    ::paste,
                    Modifier.fillMaxWidth().testTag("paste"),
                    label = { Text("Paste a code") },
                    maxLines = 4,
                )
                rejected?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                parsed?.exceptionOrNull()?.message?.let {
                    Text(it, color = MaterialTheme.colorScheme.error)
                }
                if (text.isNotEmpty() || rejected != null)
                    Action("Enter by hand", "manual") { paste("") }
                if (duplicate != null) {
                    Text(
                        "This connection is already saved as ${all.first { it.entry == duplicate }.name}."
                    )
                    Action("Open connection", "open-saved") { open(duplicate) }
                }
            }
            Field("User", "user", form.user, invalid, "The name you log in with on the computer") {
                form = form.copy(user = it)
            }
            if (code != null) {
                for ((address, pin) in code.pins) Text("$address\n${pin.type} ${pin.fingerprint}")
            } else {
                for ((index, endpoint) in form.endpoints.withIndex()) {
                    fun edit(next: Endpoint) {
                        form =
                            form.copy(
                                endpoints =
                                    form.endpoints.toMutableList().apply { set(index, next) }
                            )
                    }
                    Field(
                        "Host",
                        "host$index",
                        endpoint.host,
                        invalid,
                        "Its address, such as 192.168.1.20",
                    ) {
                        edit(endpoint.copy(host = it))
                    }
                    Field("Port", "port$index", endpoint.port, invalid) {
                        edit(endpoint.copy(port = it))
                    }
                    if (old != null) {
                        val pair =
                            known.orEmpty().entries.find {
                                endpoint.validHost &&
                                    endpoint.validPort &&
                                    it.key.same(endpoint.address())
                            }
                        if (pair != null) {
                            Text("${pair.value.type} ${pair.value.fingerprint}")
                            Action(
                                "Forget host key",
                                "forget$index",
                                enabled = !busy,
                                look = Look.DANGER,
                            ) {
                                dialog = pair.key.toString()
                            }
                        }
                        if (form.endpoints.size > 1)
                            Action(
                                "Remove address",
                                "remove$index",
                                enabled = !busy,
                                look = Look.DANGER,
                            ) {
                                form =
                                    form.copy(
                                        endpoints =
                                            form.endpoints.filterIndexed { i, _ -> i != index }
                                    )
                            }
                    }
                }
                if (old != null && form.endpoints.size < MAX_ADDRESSES)
                    Action("Add address", "more") {
                        form = form.copy(endpoints = form.endpoints + Endpoint())
                    }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(
                onClick = { save() },
                enabled = canSave,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("save"),
            ) {
                Text(if (adding) "Add" else "Save")
            }
            if (adding) {
                val addresses =
                    form.endpoints.filter { it.validHost && it.validPort }.map(Endpoint::address)
                val next =
                    listOfNotNull(
                        LAN_ASKED.takeIf { shell.needsPermission(addresses) },
                        "If the computer needs a password, you type it next."
                            .takeIf {
                                code == null
                            },
                    )
                for (line in next) Text(
                    line,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            if (old != null)
                Action("Remove connection", "remove", enabled = !busy, look = Look.DANGER) {
                    dialog = "remove"
                }
        }
    }
    val close: () -> Unit = { dialog = null }
    when (dialog) {
        null -> Unit
        "remove" ->
            Confirm(
                removalText(machine),
                "Remove connection",
                close,
            ) {
                save(remove = true)
            }
        "addresses" ->
            if (known != null)
                Confirm(
                    removed.joinToString("\n\n", transform = ::warning),
                    "Forget and save",
                    close,
                ) {
                    save(confirmed = known.orEmpty().filterKeys { it in removed })
                }
        else ->
            if (old != null)
                known
                    ?.keys
                    ?.find { it.toString() == dialog }
                    ?.let { address ->
                        Confirm(warning(address), "Forget host key", close) {
                            change {
                                shell.forget(old.id, address)
                                known = shell.pins(old)
                            }
                        }
                    }
    }
}
