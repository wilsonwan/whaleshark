package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.McpKey
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpTransport
import io.github.wilsonwan.whaleshark.sessions.mcp.keyProblem
import io.github.wilsonwan.whaleshark.sessions.mcp.keys
import io.github.wilsonwan.whaleshark.sessions.mcp.mcpHost

private const val BEARER = "Bearer "

/** Most servers want this word before a key. A key that has a word before it stays as it is. */
internal fun withBearer(key: String, bearer: Boolean) =
    if (bearer && key.isNotEmpty() && ' ' !in key) BEARER + key else key

/** Asks for one key. It is only in this field, which is emptied when the sheet or the app goes. */
@Composable
internal fun McpKeySheet(sessions: MachineSessions) {
    val book = sessions.mcp
    val entry = book.entering ?: return
    val server = sessions.mcpList()?.servers?.find { it.id == entry.server } ?: return
    val slot = server.transport.keys().find { it.key == entry.key } ?: return
    key(entry) { KeySheet(sessions, book, server, slot.key, slot.set) }
}

@Composable
private fun KeySheet(
    sessions: MachineSessions,
    book: McpBook,
    server: McpServer,
    key: McpKey,
    saved: Boolean,
) {
    val field = remember { TextFieldState() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) field.eraseKey()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            field.eraseKey()
            book.forget(McpBook.KEY)
        }
    }
    val authorization = key is McpKey.Header && key.name.equals("Authorization", ignoreCase = true)
    var bearer by remember { mutableStateOf(authorization) }
    val busy = book.busy(McpBook.KEY)
    val connected = sessions.link.state.collectAsState().value is MachineState.Connected
    val typed = field.text.toString().trim('\n', '\r')
    val value = withBearer(typed, bearer)
    val problem = if (typed.isEmpty()) null else keyProblem(key, value)
    fun close() {
        if (busy) return
        field.eraseKey()
        book.entering = null
    }
    Sheet("Key for ${server.name}", ::close, secure = true) {
        ProtectPrivateInput()
        Column(
            Modifier.verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Text(use(server, key))
            Caption(
                "It is saved on ${sessions.name}, for all of its agents, and not on this phone. Nobody can look at it there from the app."
            )
            PasswordField(
                field,
                key.title(),
                Modifier.testTag("mcp-key"),
                enabled = !busy,
                isError = problem != null,
            )
            if (authorization)
                SwitchRow(
                    "Put “Bearer” before it",
                    "mcp-bearer",
                    bearer && ' ' !in typed,
                    "Most servers want that.",
                    enabled = !busy && ' ' !in typed,
                    side = 0.dp,
                ) {
                    bearer = it
                }
            val message =
                problem
                    ?: "Not connected to ${sessions.name}.".takeIf { !connected }
                    ?: book.problem(McpBook.KEY)
            if (message != null) MessageLine(message)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action(
                    if (busy) "Saving…" else "Save",
                    "mcp-key-save",
                    enabled = connected && !busy && typed.isNotEmpty() && problem == null,
                    look = Look.FILLED,
                ) {
                    book.setKey(server, key, value)
                }
                Action("Cancel", "mcp-key-cancel", enabled = !busy, onClick = ::close)
                if (saved)
                    Action(
                        "Remove key",
                        "mcp-key-remove",
                        enabled = connected && !busy,
                        look = Look.DANGER,
                    ) {
                        book.setKey(server, key, null)
                    }
            }
        }
    }
}

private fun use(server: McpServer, key: McpKey): String {
    val to = (server.transport as? McpTransport.Remote)?.let { mcpHost(it.url).marked() }
    return when (key) {
        is McpKey.Header -> "Sent to $to as the header ${key.title()}."
        is McpKey.Variable -> "Given to the program as the variable ${key.title()}."
        McpKey.ClientSecret -> "Sent when you sign in to $to. Leave it out if you have none."
    }
}
