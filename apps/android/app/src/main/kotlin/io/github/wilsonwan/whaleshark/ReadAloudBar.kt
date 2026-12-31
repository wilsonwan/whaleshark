package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Reading one message aloud, and [on] while it is being read. */
internal class Speech(
    val on: Boolean,
    val from: ((ReadingStart) -> Unit)? = null,
    val toggle: () -> Unit,
) {
    val label
        get() = if (on) "Stop reading" else "Read aloud"
}

/** Null for a row that is no answer, or one still being written. */
@Composable
internal fun rememberSpeech(machine: String, session: String, row: ConversationRow): Speech? {
    val reader = LocalReadAloud.current ?: return null
    val source = row.markdown?.takeIf { row.isAnswer && !it.streaming } ?: return null
    val open = LocalOpenSettings.current
    val target = ReadTarget(machine, session, source.id)
    val on = reader.player.target == target
    return remember(reader, target, source.text, on, open) {
        val from = { start: ReadingStart ->
            reader.read(target, source.text, start) { open("read-aloud") }
        }
        Speech(on, from) {
            if (on) reader.player.stop()
            else reader.read(target, source.text) { open("read-aloud") }
        }
    }
}

/** What is being read aloud, over every page of the app. [open] goes to the session it is from. */
@Composable
internal fun ReadAloudBar(reader: ReadAloud, open: (ReadTarget) -> Unit) {
    val player = reader.player
    val phase = player.phase ?: return
    val target = player.target ?: return
    val words = player.failure ?: phase.words
    val failed = phase == ReadingPhase.FAILED
    val place = place(player.part, player.parts)
    @Composable
    fun Words(modifier: Modifier) {
        Column(
            modifier
                .then(
                    if (target.session.isEmpty()) Modifier
                    else
                        Modifier.clickable(onClickLabel = "Open the session", role = Role.Button) {
                            open(target)
                        }
                )
                .testTag("reading-words")
                .semantics(mergeDescendants = true) {}
                .heightIn(min = touchTarget)
                .padding(vertical = 4.dp),
            Arrangement.Center,
        ) {
            if (failed) Announcement(words)
            else {
                Text(
                    words,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (place.isNotEmpty()) Caption(place)
            }
        }
    }
    @Composable
    fun Controls() {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (failed) {
                if (player.canRetry) Chip("Try again", "reading-retry", onClick = player::resume)
            } else {
                IconAction(
                    LineIcons.skipBack,
                    "Previous paragraph",
                    "reading-back",
                    onClick = player::back,
                )
                val paused = phase == ReadingPhase.PAUSED
                IconAction(
                    if (paused) LineIcons.play else LineIcons.pause,
                    if (paused) "Go on reading" else "Pause",
                    "reading-pause",
                    onClick = player::toggle,
                )
                IconAction(
                    LineIcons.skipForward,
                    "Next paragraph",
                    "reading-forward",
                    onClick = player::forward,
                )
                SpeedChip(reader)
            }
            IconAction(
                LineIcons.x,
                if (failed) "Dismiss" else "Stop reading",
                "reading-stop",
                onClick = player::stop,
            )
        }
    }
    val side = Modifier.fillMaxWidth().testTag("reading").padding(start = 16.dp, end = 4.dp)
    if (player.missing != null || LocalDensity.current.fontScale > LARGE_TEXT)
        Column(side) {
            Words(Modifier.fillMaxWidth())
            player.missing?.let { SpeechRecovery(it, dismiss = player::stop) }
            Controls()
        }
    else
        Row(side, verticalAlignment = Alignment.CenterVertically) {
            Words(Modifier.weight(1f))
            Controls()
        }
}

@Composable
private fun SpeedChip(reader: ReadAloud) {
    var choosing by remember { mutableStateOf(false) }
    val speed = speedLabel(reader.settings.choice.speed)
    Box {
        Chip(speed, "reading-speed", label = "Speed, $speed") { choosing = true }
        if (choosing) SpeedSheet(reader) { choosing = false }
    }
}

@Composable
internal fun SpeedSheet(reader: ReadAloud, close: () -> Unit) =
    PickSheet(
        "Speed",
        "speed",
        readingSpeeds.map { PickEntry(it.toString(), speedLabel(it)) },
        reader.settings.choice.speed.toString(),
        close,
    ) {
        reader.chooseSpeed(it.toDouble())
    }
