package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Locale

private const val KEEPS_RUNNING = "Sessions keep running on the server."
private const val CLOSES = "Whaleshark closes to install it. $KEEPS_RUNNING"

private enum class UpdateChoice(val text: String, val tag: String) {
    DOWNLOAD("Download and install", "download"),
    RETRY("Retry", "retry"),
    SETTINGS("Open settings", "allow"),
    CONFIRM("Continue", "confirm"),
    PAGE("Release page", "open"),
    CANCEL("Cancel", "cancel"),
}

internal class UpdateNotice
private constructor(
    val text: String,
    val detail: String?,
    private val choices: List<UpdateChoice>,
    /** Null without a bar; below zero while the end is not known. */
    val progress: Float? = null,
    val failed: Boolean = false,
) {
    @Composable
    fun Choices(
        updates: Updates,
        area: String,
        show: @Composable (String, String, Boolean, () -> Unit) -> Unit,
    ) {
        val context = LocalContext.current
        val activity = LocalActivity.current as? MainActivity
        for ((index, choice) in choices.withIndex()) show(
            choice.text,
            area + choice.tag,
            index == 0,
        ) {
            val install = updates.install
            when (choice) {
                UpdateChoice.DOWNLOAD,
                UpdateChoice.RETRY -> updates.download()
                UpdateChoice.SETTINGS ->
                    install?.allow {
                        activity != null &&
                            SettingsPage.Installs.open(
                                activity.packageName,
                                activity.launchSettings,
                            )
                    }
                UpdateChoice.CONFIRM ->
                    (install?.state as? InstallState.Confirming)?.let {
                        activity?.startActivity(it.request)
                    }
                UpdateChoice.PAGE -> updates.state.version?.let(context::openRelease)
                UpdateChoice.CANCEL -> install?.cancel()
            }
        }
    }

    companion object {
        fun looking() =
            UpdateNotice("Looking for the newest version…", CLOSES, emptyList(), progress = -1f)

        fun of(version: String, install: InstallState?): UpdateNotice {
            val available = "Version $version is available."
            return when (install) {
                null -> UpdateNotice(available, null, listOf(UpdateChoice.PAGE))
                is InstallState.Idle ->
                    UpdateNotice(
                        available,
                        CLOSES,
                        listOf(UpdateChoice.DOWNLOAD, UpdateChoice.PAGE),
                    )
                is InstallState.Permission ->
                    UpdateNotice(
                        "Allow Whaleshark to install apps in Android's settings, so that it can update itself.",
                        null,
                        listOf(UpdateChoice.SETTINGS, UpdateChoice.PAGE, UpdateChoice.CANCEL),
                    )
                is InstallState.Waiting ->
                    UpdateNotice(
                        "Waiting for dictation or upload to finish…",
                        CLOSES,
                        listOf(UpdateChoice.CANCEL),
                    )
                is InstallState.Downloading ->
                    UpdateNotice(
                        "Downloading $version… ${amount(install)}",
                        CLOSES,
                        listOf(UpdateChoice.CANCEL),
                        install.total?.let { install.received.toFloat() / it } ?: -1f,
                    )
                is InstallState.Verifying ->
                    UpdateNotice(
                        "Verifying the download…",
                        CLOSES,
                        listOf(UpdateChoice.CANCEL),
                        -1f,
                    )
                is InstallState.Confirming ->
                    UpdateNotice(
                        "Android asks you to confirm the update.",
                        CLOSES,
                        listOf(UpdateChoice.CONFIRM, UpdateChoice.CANCEL),
                    )
                is InstallState.Installing ->
                    UpdateNotice(
                        "$CLOSING Open it again afterwards.",
                        KEEPS_RUNNING,
                        emptyList(),
                        -1f,
                    )
                is InstallState.Failed ->
                    UpdateNotice(
                        install.problem.message,
                        null,
                        listOf(UpdateChoice.RETRY, UpdateChoice.PAGE),
                        failed = true,
                    )
            }
        }

        private fun amount(state: InstallState.Downloading): String {
            fun mib(bytes: Long) = String.format(Locale.US, "%.1f", bytes / 1048576.0)
            val total = state.total?.let { " of " + mib(it) }.orEmpty()
            return mib(state.received) + total + " MiB"
        }
    }
}

/** What to say about the newer version, or null without one. */
internal fun Updates.notice() =
    state.version
        ?.takeIf { channel.newer(it, running) }
        ?.let { if (looking) UpdateNotice.looking() else UpdateNotice.of(it, install?.state) }

@Composable
private fun UpdateWords(notice: UpdateNotice, tag: String, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    Column(modifier, Arrangement.spacedBy(4.dp)) {
        Text(
            notice.text,
            Modifier.testTag(tag).semantics {
                if (notice.progress == null) liveRegion = LiveRegionMode.Polite
            },
            color = if (notice.failed) colors.error else colors.onSurface,
            style = MaterialTheme.typography.bodyMedium,
        )
        notice.detail?.let {
            Text(
                it,
                color = colors.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        notice.progress?.let { progress ->
            val bar = Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("$tag-progress")
            if (progress < 0) LinearProgressIndicator(bar)
            else LinearProgressIndicator({ progress }, bar)
        }
    }
}

/** Says on the list that a newer version is out, and how its installation goes. */
@Composable
internal fun UpdateLine(updates: Updates) {
    val state = updates.install?.state ?: InstallState.Idle
    if (state is InstallState.Idle && updates.offer == null) return
    val notice = updates.notice() ?: return
    val dismissible =
        !updates.looking && (state is InstallState.Idle || state is InstallState.Failed)
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp, end = 4.dp)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.circleArrowUp,
                contentDescription = null,
                Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            UpdateWords(
                notice,
                "update-line",
                Modifier.weight(1f).padding(end = if (dismissible) 0.dp else 12.dp),
            )
            if (dismissible)
                IconAction(LineIcons.x, "Dismiss", "update-later", onClick = updates::later)
        }
        FlowRow(
            Modifier.padding(start = 28.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            notice.Choices(updates, "update-") { text, tag, _, act ->
                Chip(text, tag, onClick = act)
            }
        }
    }
}

/** The newer version on the About page. */
@Composable
internal fun UpdateOffer(updates: Updates) {
    val notice = updates.notice() ?: return
    Column(Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) {
        UpdateWords(notice, "update-offer", Modifier.fillMaxWidth())
        FlowRow(
            Modifier.padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            notice.Choices(updates, "about-update-") { text, tag, first, act ->
                Action(text, tag, look = if (first) Look.FILLED else Look.OUTLINED, onClick = act)
            }
        }
    }
}

/** Shows Android's question about the update once the app is open and unlocked. */
@Composable
internal fun UpdateQuestion(updates: Updates, lock: AppLock) {
    val activity = LocalActivity.current ?: return
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val waiting = updates.install?.state is InstallState.Confirming
    val ready = waiting && lifecycle == Lifecycle.State.RESUMED && !lock.locked
    LaunchedEffect(ready) {
        if (ready) updates.install?.question()?.let(activity::startActivity)
    }
}
