package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.ui.NavDisplay
import io.github.wilsonwan.whaleshark.connection.MachineEntry

@Composable
internal fun Action(text: String, tag: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).testTag(tag),
    ) {
        Text(text)
    }
}

@Composable
internal fun Header(
    title: String,
    back: (() -> Unit)? = null,
    menu: Map<String, () -> Unit> = emptyMap(),
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) Action("Back", "back", onClick = back)
        Text(
            title,
            Modifier.weight(1f).padding(horizontal = 8.dp),
            style = MaterialTheme.typography.titleLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (menu.isNotEmpty()) {
            var open by rememberSaveable { mutableStateOf(false) }
            Box {
                Action("Menu", "menu-$title") { open = true }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    for ((label, action) in menu) DropdownMenuItem(
                        text = { Text(label) },
                        onClick = {
                            open = false
                            action()
                        },
                        modifier = Modifier.heightIn(min = 48.dp).testTag("menu-$label"),
                    )
                }
            }
        }
    }
}

@Composable
internal fun Confirm(message: String, label: String, dismiss: () -> Unit, confirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss,
        text = { Text(message, Modifier.verticalScroll(rememberScrollState())) },
        confirmButton = { Action(label, "confirm", onClick = confirm) },
        dismissButton = { Action("Cancel", "cancel", onClick = dismiss) },
    )
}

@Composable
internal fun ShellScreen(shell: Shell) {
    val machines by shell.machines.collectAsState()
    val message by shell.message.collectAsState()
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var over by rememberSaveable { mutableStateOf<String?>(null) }
    val permission =
        rememberLauncherForActivityResult(RequestPermission()) { granted ->
            if (!granted) shell.message.value = LAN_REFUSED
            shell.pendingPermission?.let(shell::connect)
            shell.pendingPermission = null
        }
    val connect: (MachineEntry) -> Unit = { entry ->
        if (Build.VERSION.SDK_INT >= 37 && shell.needsPermission(entry)) {
            shell.pendingPermission = entry.id
            permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
        } else shell.connect(entry.id)
    }
    val open: (MachineEntry) -> Unit = {
        selected = it.id
        over = null
    }
    val addState by shell.addState.collectAsState()
    LaunchedEffect(addState) {
        val saved = addState as? AddState.Saved ?: return@LaunchedEffect
        if (shell.addState.compareAndSet(saved, AddState.Idle)) {
            open(saved.entry)
            connect(saved.entry)
        }
    }
    val back: () -> Unit = { if (over != null) over = null else selected = null }
    val all = machines
    Surface(Modifier.fillMaxSize()) {
        if (all != null)
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val wide = maxWidth >= 600.dp
                val machine = all.find { it.entry.id == selected }
                val stack =
                    listOfNotNull("machines", machine?.entry?.id?.let { "machine/$it" }, over)
                val list: @Composable () -> Unit = {
                    MachinesList(all, selected, open, connect, { over = "add" }, { over = "key" })
                }
                Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                    message?.let { text ->
                        Row(
                            Modifier.padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(text, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                            Action("Dismiss", "dismiss") { shell.message.value = null }
                        }
                    }
                    NavDisplay(backStack = stack, onBack = back, modifier = Modifier.weight(1f)) {
                        route ->
                        NavEntry(route) {
                            when (route) {
                                "machines" -> list()
                                "key" -> PhoneKeyScreen(shell.keys, back)
                                "add",
                                "settings" -> {
                                    val old = if (route == "settings") machine?.entry else null
                                    if (route == "add" || old != null)
                                        MachineForm(
                                            shell,
                                            all.map { it.entry },
                                            old,
                                            back,
                                            open,
                                            onEdited = { removed ->
                                                over = null
                                                if (removed) selected = null
                                            },
                                        )
                                }
                                else ->
                                    all.find { "machine/${it.entry.id}" == route }
                                        ?.let { item ->
                                            Row(Modifier.fillMaxSize()) {
                                                if (wide) {
                                                    Box(Modifier.weight(0.42f)) { list() }
                                                    VerticalDivider()
                                                }
                                                Box(Modifier.weight(0.58f)) {
                                                    MachinePane(
                                                        item,
                                                        back,
                                                        { connect(item.entry) },
                                                        { over = "settings" },
                                                    )
                                                }
                                            }
                                        }
                            }
                        }
                    }
                }
            }
        PromptDialogs(shell.prompts)
    }
}
