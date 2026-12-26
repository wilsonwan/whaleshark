package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ChangeKind
import io.github.wilsonwan.whaleshark.protocol.ForgeTask
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The state of a run, a job or a step, from the forge's status and result. */
internal fun taskState(status: String, result: String?): ForgeState =
    when (status) {
        "queued" -> ForgeState(LineIcons.clock, "Queued", null)
        "waiting" -> ForgeState(LineIcons.clock, "Waiting", ColorTokens.statusApprBadgeFg)
        "running" -> ForgeState(LineIcons.circlePlay, "Running", ColorTokens.statusWorking)
        else ->
            when (result) {
                "passed" -> ForgeState(LineIcons.circleCheck, "Passed", ColorTokens.statusDone)
                "failed" -> ForgeState(LineIcons.circleX, "Failed", ColorTokens.statusError)
                "timed-out" -> ForgeState(LineIcons.circleX, "Timed out", ColorTokens.statusError)
                "needs-action" ->
                    ForgeState(
                        LineIcons.circleAlert,
                        "Waits for your yes",
                        ColorTokens.statusApprBadgeFg,
                    )
                "cancelled" -> ForgeState(LineIcons.circleX, "Cancelled", null)
                "skipped" -> ForgeState(LineIcons.circle, "Skipped", null)
                else -> ForgeState(LineIcons.circle, "Done", null)
            }
    }

internal fun ForgeTask.forgeState() = taskState(status, result)

internal fun checkState(state: String): ForgeState =
    when (state) {
        "passed" -> ForgeState(LineIcons.circleCheck, "Passed", ColorTokens.statusDone)
        "failed" -> ForgeState(LineIcons.circleX, "Failed", ColorTokens.statusError)
        "pending" -> ForgeState(LineIcons.clock, "Pending", null)
        "skipped" -> ForgeState(LineIcons.circle, "Skipped", null)
        else -> ForgeState(LineIcons.circle, "Unknown", null)
    }

internal fun ChangeKind.forgeState(): ForgeState =
    when (this) {
        ChangeKind.ADDED -> ForgeState(LineIcons.plus, "Added", ColorTokens.githubOpen)
        ChangeKind.MODIFIED -> ForgeState(LineIcons.pencil, "Modified", null)
        ChangeKind.DELETED -> ForgeState(LineIcons.trash, "Deleted", ColorTokens.githubClosed)
        ChangeKind.RENAMED -> ForgeState(LineIcons.file, "Renamed", null)
    }

internal fun ForgeTask.timing(time: TimeWords): String? {
    val start = startedAt ?: return null
    val end = completedAt ?: return "started ${time.dated(start)}"
    return duration((end - start).coerceAtLeast(0))
}

/**
 * One line of an item's page: a mark in the state's colour, a title, and below it the state's words
 * in that colour followed by [detail]. Clickable when [onClick] is given.
 */
@Composable
internal fun ForgeLine(
    state: ForgeState,
    title: AnnotatedString,
    detail: AnnotatedString?,
    modifier: Modifier = Modifier,
    small: Boolean = false,
    enabled: Boolean = true,
    clickLabel: String? = null,
    onClick: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
) {
    val tint = state.tint()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val second =
        remember(state, detail, tint) {
            buildAnnotatedString {
                if (state.words.isNotEmpty())
                    withStyle(SpanStyle(color = tint)) { append(state.words) }
                if (state.words.isNotEmpty() && detail != null) append(" · ")
                if (detail != null) append(detail)
            }
        }
    val action =
        if (onClick == null) Modifier.semantics(mergeDescendants = true) {}
        else
            Modifier.clickable(
                enabled = enabled,
                onClickLabel = clickLabel,
                role = Role.Button,
                onClick = onClick,
            )
    Row(
        Modifier.fillMaxWidth().heightIn(min = if (onClick == null) 0.dp else 48.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f)
                .then(action)
                .then(modifier)
                .padding(vertical = if (small) 4.dp else 8.dp)
                .alpha(if (enabled) 1f else 0.6f),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                state.icon,
                contentDescription = null,
                Modifier.size(if (small) 16.dp else 20.dp),
                tint = tint,
            )
            if (small)
                Row(
                    Modifier.weight(1f),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterVertically,
                ) {
                    Text(
                        title,
                        Modifier.weight(1f),
                        inlineContent = marks,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Text(
                        second,
                        inlineContent = marks,
                        color = muted,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            else
                Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                    Text(title, inlineContent = marks, style = MaterialTheme.typography.bodyLarge)
                    if (second.isNotEmpty())
                        Text(
                            second,
                            inlineContent = marks,
                            color = muted,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                }
            if (onClick != null)
                Icon(
                    LineIcons.chevronRight,
                    contentDescription = null,
                    Modifier.size(18.dp),
                    tint = muted,
                )
        }
        trailing()
    }
}

/** Opens a GitHub link after asking, or null when [url] is not one the app opens. */
@Composable
internal fun githubOpener(url: String?): (() -> Unit)? {
    val link = githubLink(url) ?: return null
    var show by remember(link) { mutableStateOf(false) }
    if (show) LinkDialog(link) { show = false }
    return { show = true }
}
