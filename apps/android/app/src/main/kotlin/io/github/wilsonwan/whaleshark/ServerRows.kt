package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.SessionPort

private fun SessionServers.detail(row: SessionPort): String {
    val origin =
        when (row.source) {
            "terminal" -> terminals.find { it.id == row.terminal }?.name ?: "Terminal"
            "agent" -> "Agent"
            else -> "In the session folder"
        }
    return listOfNotNull(origin, row.program).joinToString(" · ") { it.oneLine() }
}

@Composable
private fun ServerRow(servers: SessionServers, row: SessionPort, tag: String, open: (Int) -> Unit) {
    val address = "localhost:${row.port}"
    val stopping = servers.stopping == row.port
    Row(
        Modifier.fillMaxWidth().padding(end = sheetMargin),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SheetRow(
            address,
            tag,
            opens(servers.canOpen && !stopping) { open(row.port) },
            Modifier.weight(1f),
            plain = true,
            detail = servers.detail(row),
            detailLines = 2,
        )
        if (row.source != null && row.stopToken != null) {
            val word = if (stopping) "Stopping…" else "Stop"
            Chip(
                word,
                "stop-server-${row.port}",
                label = "$word $address",
                enabled = servers.stopping == null,
            ) {
                servers.stop(row)
            }
        }
    }
    servers.stopFailure
        ?.takeIf { it.port == row.port }
        ?.let {
            Box(Modifier.rowRoom().padding(bottom = 6.dp)) { MessageLine(it.message) }
        }
}

internal fun LazyListScope.serverRows(
    servers: SessionServers,
    prefix: String,
    open: (Int) -> Unit,
) {
    val ports = servers.ports
    val problem = servers.failure
    val failed = servers.stopFailure
    item { Group("Servers") }
    val hint =
        when {
            !servers.enabled -> "Find local servers is off."
            problem != null -> null
            ports == null -> "Looking for local servers…"
            ports.isEmpty() -> "Pages will appear here when a server starts."
            else -> null
        }
    if (hint != null)
        item {
            Caption(hint, Modifier.rowRoom().padding(vertical = 8.dp).testTag("server-status"))
        }
    if (problem != null)
        item {
            Row(Modifier.rowRoom(), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { MessageLine(problem) }
                Chip("Retry", "retry-servers", onClick = servers::retry)
            }
        }
    items(ports.orEmpty(), key = { "server-${it.port}" }) { row ->
        ServerRow(servers, row, "$prefix${row.port}", open)
    }
    if (failed != null && ports.orEmpty().none { it.port == failed.port })
        item {
            Box(Modifier.rowRoom()) { MessageLine("localhost:${failed.port} · ${failed.message}") }
        }
}
