package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.setup.Outcome
import io.github.wilsonwan.whaleshark.setup.Status as ServerStatus
import io.github.wilsonwan.whaleshark.setup.Step
import io.github.wilsonwan.whaleshark.setup.TOO_OLD

/** What the person can press where a computer has no server. */
internal enum class InstallNext(val label: String, val command: ServerCommand) {
    INSTALL("Install", ServerCommand.INSTALL),
    REPAIR("Repair server", ServerCommand.INSTALL),
    RETRY("Try again", ServerCommand.INSTALL),
    SIGN_IN("Sign in", ServerCommand.CHECK),
    CHECK("Check again", ServerCommand.CHECK),
}

/** Null while there is nothing to press: an install or a look at the computer runs. */
internal fun ServerView.installNext(): InstallNext? =
    when {
        release == null || busy || !repair && progress.result is Outcome.Installed -> null
        repair && !installFailed -> InstallNext.REPAIR
        offer?.install == true -> if (installFailed) InstallNext.RETRY else InstallNext.INSTALL
        asksSignIn -> InstallNext.SIGN_IN
        else -> InstallNext.CHECK
    }

/**
 * Why the computer has no server and does not get one now, and what to do about it. Null when
 * nothing is in the way.
 */
internal fun ServerView.whyNotInstalled(name: String): String? {
    val said = failure ?: refreshFailure
    return when {
        release == null ->
            "This build of the app has no server to install. Get Whaleshark from its download page."
        busy -> null
        repair && !installFailed -> offer?.message
        offer?.install == true && !installFailed ->
            "Whaleshark was set up on $name before, but its program is gone."
                .takeIf { offer.replaces }
        offer != null && !offer.install ->
            if (offer.status in listOf(ServerStatus.CURRENT, ServerStatus.OLDER))
                "The server on $name did not answer. Check again before installing."
            else offer.message
        asksSignIn -> "$name asks you to sign in before Whaleshark can be installed."
        said == null -> null
        repair && said.unknown ->
            "The connection was lost. Reconnect to $name and check whether the repair finished."
        repair && said.step == Step.INSTALL && said.exit == 4 ->
            "The installer could not use the server folder. Update Whaleshark on this phone, then try again."
        repair && said.step == Step.INSTALL && said.exit == 5 ->
            "The service may still be running. Connect to it or stop it on $name, then try again."
        repair && said.step == Step.INSTALL && said.exit == 8 ->
            "A newer server is already on $name. Update this app."
        repair && said.step == Step.INSTALL ->
            "The server could not be installed. Check the service and file permissions on $name, then try again."
        repair && said.step == Step.VERIFY ->
            "The download was damaged. Check the connection on $name and try again."
        repair && said.step == Step.UNPACK ->
            "The download could not be unpacked. Check free space on $name and try again."
        said.unknown ->
            "The connection was lost during the install. It goes on once $name is reached again."
        said.step == Step.DOWNLOAD && said.message != TOO_OLD ->
            "$name could not download the server. Check that it can reach github.com."
        said.isLog -> "The install on $name stopped at “${said.step?.title ?: "Preparing setup"}”."
        else -> said.message
    }
}

/** Whether the message is what the computer wrote, and not a sentence of the app. */
internal val ServerFailure.isLog
    get() = !unknown && ('\n' in message || "failed (exit $exit)" in message)

/** One place to press for all of it. What is missing there is looked at again before an install. */
internal fun ServerPanel.press(
    next: InstallNext,
    view: ServerView,
    dialogs: ServerDialogs,
) {
    if (next.command == ServerCommand.INSTALL) dialogs.confirm(this, view)
    else if (sendIfCurrent(next.command, view)) want()
}

/** What the computer itself said, closed until the person asks. */
@Composable
internal fun InstallLog(failure: ServerFailure) {
    var open by rememberSaveable(failure) { mutableStateOf(false) }
    DetailsToggle("What it said", "install-log", open) { open = !open }
    if (!open) return
    Text(
        failure.message,
        Modifier.testTag("install-log-text")
            .heightIn(max = 192.dp)
            .verticalScroll(rememberScrollState()),
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.bodySmall,
    )
    CopyButton("Copy", "install-log-copy", failure.message)
}

/** The step of the install that runs. */
@Composable
internal fun RunningInstall(
    title: String,
    panel: ServerPanel,
    view: ServerView,
    suffix: String = "",
) {
    KeepAwake()
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
        Column(Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            Text(
                view.progress.step?.title ?: "Preparing setup…",
                Modifier.testTag("install-step$suffix"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        CancelInstall(panel, view, suffix = suffix)
    }
}

/** Why there is no server on the computer, or that one is on its way, with what to press. */
@Composable
internal fun InstallHere(
    name: String,
    panel: ServerPanel,
    view: ServerView,
    dialogs: ServerDialogs,
    modifier: Modifier = Modifier,
    suffix: String = "",
) {
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        if (view.installing)
            return@Column RunningInstall("Installing Whaleshark on $name", panel, view, suffix)
        val why = view.whyNotInstalled(name)
        val waits =
            when {
                why != null -> null
                view.progress.result is Outcome.Installed -> "Whaleshark is on $name. Connecting…"
                view.busy -> "Checking $name…"
                else -> null
            }
        (why ?: waits)?.let {
            Text(
                it,
                Modifier.testTag("install-why$suffix").semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        view.installNext()?.let { next ->
            Action(next.label, "install-next$suffix", look = Look.FILLED) {
                panel.press(next, view, dialogs)
            }
        }
    }
}
