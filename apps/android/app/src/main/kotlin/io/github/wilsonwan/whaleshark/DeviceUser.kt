package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import io.github.wilsonwan.whaleshark.protocol.DeviceAct
import io.github.wilsonwan.whaleshark.protocol.DeviceUse
import io.github.wilsonwan.whaleshark.protocol.EntityData

/** Whose agent uses a device. [title] is that of its session, once the app knows it. */
internal data class DeviceUser(val isOwn: Boolean, val title: String?) {
    val agent
        get() =
            when {
                isOwn -> "The agent"
                title == null -> "Another agent"
                else -> "The agent of “${title.marked()}”"
            }

    val tester
        get() =
            when {
                isOwn -> "The agent"
                title == null -> "Another agent"
                else -> "“${title.marked()}”"
            }

    val inList
        get() =
            when {
                isOwn -> "the agent uses it"
                title == null -> "another agent uses it"
                else -> "“${title.marked()}” uses it"
            }
}

@Composable
internal fun Machine.userOf(use: DeviceUse, session: String) =
    DeviceUser(
        use.session == session,
        (directory().session(use.session)?.data as? EntityData.Session)?.title?.ifBlank { null },
    )

private val DeviceAct.words
    get() =
        when (this) {
            DeviceAct.LOOK -> "looks at the screen"
            DeviceAct.TAP -> "taps"
            DeviceAct.HOLD -> "presses and holds"
            DeviceAct.SWIPE -> "swipes"
            DeviceAct.TYPE -> "types"
            DeviceAct.KEY -> "presses a button"
            DeviceAct.TURN -> "turns the device"
            DeviceAct.INSTALL -> "installs an app"
            DeviceAct.OPEN -> "opens an app"
            DeviceAct.LOG -> "reads the log"
            DeviceAct.START -> "starts the device"
            DeviceAct.STOP -> "stops the device"
        }

/** What the agent does, as the rest of a sentence. */
internal val DeviceUse.words
    get() =
        when (val seconds = person?.goesOnIn) {
            null ->
                if (person != null) "waits while you use it" else act?.words ?: "uses the device"
            else -> "goes on in $seconds s"
        }

/** The same for a screen reader, without the steps and seconds that change all the time. */
internal val DeviceUse.calmWords
    get() =
        when {
            person == null -> "uses the device"
            person?.goesOnIn == null -> "waits while you use it"
            else -> "goes on soon"
        }

/** The line under a device that says what the agent does there, or that it waits for the person. */
@Composable
internal fun UseOfDevice(use: DeviceUse, user: DeviceUser) {
    if (use.person == null) WorkingDot()
    val agent = user.agent
    val style = MaterialTheme.typography.bodyMedium
    Row(
        Modifier.clearAndSetSemantics {
            text = AnnotatedString("$agent ${use.calmWords}")
        }
    ) {
        Text(
            remember(agent) { revealHidden(agent) },
            Modifier.weight(1f, fill = false),
            inlineContent = marks,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = style,
        )
        Text(" ${use.words}", style = style)
    }
}

/** What a person who controls the device reads: whether the agent waits, and how long. */
@Composable
internal fun WordsInControl(
    use: DeviceUse?,
    user: DeviceUser?,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    lines: Int = 1,
) {
    val agent = user?.agent
    val seconds = use?.person?.goesOnIn
    val (words, calm) =
        when {
            use == null || agent == null -> "You use it".let { it to it }
            use.person == null -> "$agent ${use.words}" to "$agent ${use.calmWords}"
            seconds == null -> "$agent waits".let { it to it }
            else -> "$agent goes on in $seconds s" to "$agent goes on soon"
        }
    Text(
        words,
        Modifier.testTag("device-control").clearAndSetSemantics {
            liveRegion = LiveRegionMode.Polite
            text = AnnotatedString(calm)
        },
        color = color,
        textAlign = if (lines > 1) TextAlign.Center else null,
        maxLines = lines,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodySmall,
    )
}
