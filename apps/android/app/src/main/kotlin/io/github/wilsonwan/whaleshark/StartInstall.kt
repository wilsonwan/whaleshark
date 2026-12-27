package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.AnnotatedString
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.Outcome

/** True while Whaleshark is not on the computer, and until the first connection after it is. */
internal fun ServerView.installsNext(state: MachineState?): Boolean {
    if ((state as? MachineState.NotInstalled)?.reason == NotInstalledReason.Missing) return true
    if (progress.action != Operation.INSTALL) return false
    return running || progress.result is Outcome.Installed && state is MachineState.Connecting
}

/** Puts Whaleshark on the computer from the page of a computer that was added. */
@Composable
internal fun InstallPage(
    name: String,
    panel: ServerPanel,
    view: ServerView,
    later: () -> Unit,
    openConnection: () -> Unit,
) {
    val offer = view.offer
    val installing = view.installing
    val installed = !view.repair && view.progress.result is Outcome.Installed
    val next = view.installNext()
    var replacing by remember(panel) { mutableStateOf<ServerView?>(null) }
    fun install() {
        if (offer?.replaces == true && !view.repair) replacing = view
        else panel.sendIfCurrent(ServerCommand.INSTALL, view)
    }
    StepPage(
        if (view.repair) "Repair the server on $name" else "Put Whaleshark on your computer",
        AnnotatedString(
            when {
                installing -> "You can look around meanwhile. Keep the app open until it is done."
                installed -> "It is on $name. Connecting…"
                view.checking -> "Checking $name…"
                else ->
                    view.whyNotInstalled(name)
                        ?: "Your agents work on $name, so Whaleshark has to be there too."
            }
        ),
        {
            when {
                installing -> MainAction("Installing…", "start-install", enabled = false) {}
                installed -> MainAction("Connecting…", "start-install", enabled = false) {}
                view.release == null ->
                    MainAction("Open the connection", "start-connection", onClick = openConnection)
                next == null -> MainAction("Checking…", "start-check", enabled = false) {}
                next.command == ServerCommand.INSTALL ->
                    MainAction(next.label, "start-install", onClick = ::install)
                else ->
                    MainAction(next.label, "start-check") {
                        if (panel.sendIfCurrent(next.command, view)) panel.want()
                    }
            }
        },
        {
            if (installed) QuietAction("Open the connection", "start-connection", openConnection)
            else if (installing && view.progress.canCancel)
                QuietAction("Cancel", "server-cancel") {
                    panel.sendIfCurrent(ServerCommand.CANCEL, view)
                }
        },
        later = later,
    ) {
        if (installing) {
            KeepAwake()
            InstallSteps(view.progress.step)
        } else if (!installed) {
            view.failure?.let { InstallLog(it) }
            if (offer?.install == true) InstallDetails(view)
        }
    }
    replacing?.let { shown ->
        Confirm(replaceQuestion(name), "Replace", { replacing = null }) {
            replacing = null
            panel.current().takeIf(shown::sameOffer)?.let {
                panel.sendIfCurrent(ServerCommand.INSTALL, it)
            }
        }
    }
}
