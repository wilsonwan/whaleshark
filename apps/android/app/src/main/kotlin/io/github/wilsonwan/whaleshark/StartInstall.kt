package io.github.wilsonwan.whaleshark

import androidx.compose.material3.Text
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
    return running ||
        progress.result is Outcome.Installed &&
            (state is MachineState.Connecting ||
                state is MachineState.NotRunning ||
                state is MachineState.Reconnecting)
}

/** Puts Whaleshark on the computer from within Getting started. */
@Composable
internal fun InstallPage(
    step: StartStep,
    name: String,
    panel: ServerPanel,
    view: ServerView,
    openConnection: () -> Unit,
) {
    val offer = view.offer
    val installing = view.installing
    val installed = view.progress.result is Outcome.Installed
    val failed = view.installFailed
    var replacing by remember(panel) { mutableStateOf<ServerView?>(null) }
    fun install() {
        if (offer?.replaces == true) replacing = view
        else panel.sendIfCurrent(ServerCommand.INSTALL, view)
    }
    StepPage(
        step,
        "Put Whaleshark on your computer",
        AnnotatedString(
            when {
                installing -> "You can look around meanwhile. Keep the app open until it is done."
                installed -> "It is on $name. Connecting…"
                view.checking -> "Checking $name…"
                view.release == null || offer?.install != true ->
                    offer?.message ?: "Whaleshark is not on $name yet."
                failed -> "That did not work. You can try it again."
                else -> "Your agents work on $name, so Whaleshark has to be there too."
            }
        ),
        {
            when {
                installing -> MainAction("Installing…", "start-install", enabled = false) {}
                installed -> MainAction("Connecting…", "start-install", enabled = false) {}
                view.release == null ->
                    MainAction("Open the connection", "start-connection", onClick = openConnection)
                offer?.install == true ->
                    MainAction(
                        if (failed) "Try again" else "Install",
                        "start-install",
                        enabled = !view.busy,
                        onClick = ::install,
                    )
                view.checking -> MainAction("Checking…", "start-check", enabled = false) {}
                else ->
                    MainAction("Check again", "start-check", enabled = !view.busy) {
                        panel.sendIfCurrent(ServerCommand.CHECK, view)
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
        later = !installing,
    ) {
        if (installing) {
            KeepAwake()
            InstallSteps(view.progress.step)
        } else if (!installed) {
            if (view.release == null) Text("This build of the app carries no server release.")
            ServerReport(name, view)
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
