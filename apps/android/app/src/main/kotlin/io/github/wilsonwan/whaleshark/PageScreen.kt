package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.PageRecord
import io.github.wilsonwan.whaleshark.sessions.SessionResult

private const val SCRIPT_HINT =
    "This page uses scripts, which do not run on the phone. Parts of it may be missing. Open it in the desktop app to see all of it."

@Composable
internal fun PageScreen(machine: MachineSessions, viewer: PageViewer) {
    val connection = machine.link.state.collectAsState().value as? Connected
    Column(Modifier.fillMaxSize().testTag("page-screen")) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Action("Back", "page-back") { machine.closePage() }
            Box(Modifier.weight(1f).heightIn(max = 80.dp).verticalScroll(rememberScrollState())) {
                ProvideTextStyle(MaterialTheme.typography.titleMedium) { Revealed(viewer.title) }
            }
            Action("Reload", "page-reload", connection != null) { viewer.reload() }
            key(connection, viewer) { PagesMenu(machine, viewer, connection) }
        }
        HorizontalDivider()
        when (val state = viewer.state) {
            PageState.Loading ->
                LinearProgressIndicator(Modifier.fillMaxWidth().testTag("page-loading"))
            PageState.Offline -> Text("Offline")
            PageState.Removed -> Text(PAGE_REMOVED)
            PageState.Unsupported -> Text(UPDATE_SERVER)
            is PageState.Stopped -> Text(state.reason.message)
            is PageState.Failed -> {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                    Revealed(state.message)
                    Action("Try again", "page-retry") { viewer.reload() }
                }
            }
            is PageState.Ready -> {
                if (state.scripts && !viewer.dismissed) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(max = 144.dp).padding(horizontal = 12.dp)
                    ) {
                        Text(
                            SCRIPT_HINT,
                            Modifier.weight(1f).verticalScroll(rememberScrollState()),
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Action("Close", "close-hint") { viewer.dismissed = true }
                    }
                }
                key(state) {
                    AndroidView(
                        factory = { PageFrame(it).also { frame -> viewer.attach(frame, state) } },
                        modifier = Modifier.fillMaxSize().testTag("page-content"),
                        onRelease = viewer::detach,
                    )
                }
            }
        }
    }
}

@Composable
private fun PagesMenu(machine: MachineSessions, viewer: PageViewer, connection: Connected?) {
    var open by remember { mutableStateOf(false) }
    Box {
        Action("Pages", "pages", connection != null) { open = true }
        if (open && connection != null) {
            var result by remember { mutableStateOf<SessionResult<List<PageRecord>>?>(null) }
            val timeline by viewer.store.snapshot.collectAsState()
            LaunchedEffect(timeline.pages, viewer.state) {
                result = null
                val reply = machine.actions.pages(connection, viewer.store.session)
                if (machine.page === viewer && machine.connection === connection) result = reply
            }
            DropdownMenu(expanded = true, onDismissRequest = { open = false }) {
                when (val list = result) {
                    null -> Text("Loading…")
                    is SessionResult.Failure ->
                        Revealed(
                            if (list.code == ErrorCodes.UNKNOWN_METHOD) UPDATE_SERVER
                            else list.message
                        )
                    is SessionResult.Success -> {
                        if (list.value.isEmpty()) Text("No pages yet.")
                        for (page in list.value) DropdownMenuItem(
                            text = { Revealed(page.title) },
                            enabled = !page.removed,
                            modifier = Modifier.testTag("page-${page.id}"),
                            onClick = {
                                open = false
                                if (machine.page === viewer && machine.connection === connection)
                                    machine.openPage(viewer.store, page.id, page.title)
                            },
                        )
                    }
                }
            }
        }
    }
}
