package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.computers.OtherComputers
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Those of the person's computers that this phone does not have, with the way to them. */
@Composable
internal fun YourOtherComputers(
    others: OtherComputers,
    connect: (List<ListedComputer>) -> Unit,
) {
    val listed by others.entries.collectAsState()
    if (listed.isEmpty()) return
    var forgetting by remember { mutableStateOf<ListedComputer?>(null) }
    val open = listed.filter { it.canConnect }
    Column(Modifier.testTag("other-computers").padding(bottom = 16.dp)) {
        SectionHeading("Your other computers", side = 20.dp)
        for (computer in listed) key(computer.id) {
            ComputerRow(
                computer,
                connect = { connect(listOf(computer)) },
                hide = { others.hide(computer.id) },
                forget = { forgetting = computer },
            )
        }
        if (open.size > 1)
            Action("Connect all", "connect-all", Modifier.padding(horizontal = 20.dp)) {
                connect(open.take(Access.MAX_COMPUTERS))
            }
    }
    forgetting?.let { computer ->
        ForgetDialog(computer.name, { forgetting = null }) { others.forget(computer.id) }
    }
}

@Composable
private fun ComputerRow(
    computer: ListedComputer,
    connect: () -> Unit,
    hide: () -> Unit,
    forget: () -> Unit,
) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val address = computer.addresses.firstOrNull()?.let { "${computer.user}@${it.address}" }
    val more = computer.closed ?: address
    var menu by remember { mutableStateOf(false) }
    fun choose(act: () -> Unit) {
        menu = false
        act()
    }
    Row(
        Modifier.fillMaxWidth()
            .testTag("listed-${computer.id}")
            .heightIn(min = 56.dp)
            .padding(start = 20.dp, top = 8.dp, end = 8.dp, bottom = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides quiet) {
            Box(Modifier.widthIn(min = 24.dp)) {
                ProvideTextStyle(MaterialTheme.typography.bodyLarge) {
                    ConnectionIcon(MachineIcon.known(computer.icon) ?: MachineIcon.SERVER)
                }
            }
        }
        FlowRow(
            Modifier.weight(1f),
            Arrangement.spacedBy(8.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).widthIn(min = 96.dp)) {
                Text(computer.name, style = MaterialTheme.typography.bodyLarge)
                more?.let {
                    Text(it, color = quiet, style = MaterialTheme.typography.bodyMedium)
                }
            }
            if (computer.canConnect)
                Action("Connect", "connect-${computer.id}", look = Look.TONAL, onClick = connect)
        }
        Box {
            IconAction(
                LineIcons.ellipsisVertical,
                "More for ${computer.name}",
                "more-${computer.id}",
                tint = quiet,
            ) {
                menu = true
            }
            RoundMenu(menu, { menu = false }) {
                MenuItem("Hide", null, "hide-computer", "On this phone only") { choose(hide) }
                MenuItem("Forget everywhere…", null, "forget-computer") { choose(forget) }
            }
        }
    }
}

@Composable
private fun ForgetDialog(name: String, close: () -> Unit, forget: () -> Unit) =
    Confirm(
        "Forget $name everywhere?\n\n$name goes off this list on all your devices. It comes back when you connect to it again.\n\nThis takes nobody’s access away. A device that is connected to $name stays connected. To take access away, open Connections in the desktop app and remove the device from $name, under Phones.",
        "Forget",
        close,
    ) {
        close()
        forget()
    }
