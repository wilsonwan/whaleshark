package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import io.github.wilsonwan.whaleshark.protocol.ProofPicture
import io.github.wilsonwan.whaleshark.protocol.ProofShows
import java.io.File
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope

private const val NO_VOICE = "No voice is ready to read aloud. Choose one in the settings."

/** How far from its moment the pin of a note still shows, in milliseconds. */
private const val AROUND_MOMENT = 300L

/** The video once it is on the phone, and its first picture until then. */
@Composable
internal fun ColumnScope.VideoReview(review: ProofReview, video: ProofShows.Video) {
    val machine = review.machine
    var attempt by remember { mutableIntStateOf(0) }
    val read by
        produceState<VideoRead>(VideoRead.Loading(0, moving = true), review, attempt) {
            value = VideoRead.Loading(0, moving = true)
            value =
                machine.proofVideos.read(machine, review.session, review.item, video.size) {
                    value = it
                }
        }
    when (val now = read) {
        is VideoRead.Ready -> VideoStage(review, video, now.file)
        is VideoRead.Loading,
        is VideoRead.Failed -> {
            ProofStage(
                IntSize(video.width, video.height),
                review.proof.title,
                emptyList(),
                Modifier.weight(1f).fillMaxWidth(),
                mark = null,
            ) {
                ProofImage(review, ProofPicture.PICTURE, it)
            }
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                if (now is VideoRead.Loading) {
                    LinearProgressIndicator(
                        { if (video.size == 0L) 0f else now.received.toFloat() / video.size },
                        Modifier.fillMaxWidth().testTag("proof-loading").semantics {
                            contentDescription = "Loading the video"
                        },
                    )
                    if (!now.moving)
                        MessageLine(
                            "Not connected to ${machine.name}.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                } else if (now is VideoRead.Failed) {
                    MessageLine(now.words)
                    Action("Try again", "proof-again") { attempt++ }
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.VideoStage(review: ProofReview, video: ProofShows.Video, file: File) {
    val machine = review.machine
    val scope = rememberCoroutineScope()
    val film = remember(file) { machine.films(file) }
    val player = remember(film) { ProofPlayer(video, film, scope, review.at, machine.clock) }
    DisposableEffect(player) {
        onDispose {
            review.at = player.at
            player.close()
        }
    }
    LifecycleStartEffect(player) { onStopOrDispose { player.pause() } }
    val narration = rememberNarration(machine, player, scope)
    var begun by remember(player) { mutableStateOf(review.at > 0 || review.notes.isNotEmpty()) }
    LaunchedEffect(player, narration.settled) {
        if (!narration.settled || begun) return@LaunchedEffect
        begun = true
        if (review.open == null) player.play()
    }
    val box = review.open
    LaunchedEffect(box) {
        if (box == null) return@LaunchedEffect
        player.pause()
        box.mark.note.at?.let(player::seek)
    }
    if (player.playing) KeepAwake()

    ProofStage(
        IntSize(video.width, video.height),
        review.proof.title,
        review.pins { abs(player.at - (it.note.at ?: 0)) <= AROUND_MOMENT },
        Modifier.weight(1f).fillMaxWidth(),
        mark =
            if (review.sending) null
            else
                { x, y ->
                    player.pause()
                    review.start(ProofNote(x, y, "", at = player.at), film.picture())
                },
    ) {
        if (film.broken) ProofImage(review, ProofPicture.PICTURE, it)
        else film.Show(it.clip(MaterialTheme.shapes.medium))
    }
    if (box == null) {
        val caption = player.caption?.text.orEmpty()
        Box(
            Modifier.fillMaxWidth()
                .heightIn(min = 64.dp)
                .padding(horizontal = 18.dp, vertical = 8.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                remember(caption) { revealHidden(caption) },
                Modifier.testTag("proof-caption"),
                inlineContent = marks,
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.bodyLarge,
            )
        }
    }
    ProofControls(
        player,
        video.duration,
        review.notes.mapNotNull { it.note.at },
        machine.proofSound.on,
        enabled = box == null,
        machine.proofSound::choose,
    )
    val problem = if (film.broken) "This phone cannot play the video." else narration.problem
    if (problem != null && box == null)
        Box(Modifier.padding(horizontal = 18.dp)) {
            MessageLine(problem, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
}

/** The voice of a video. It is [settled] once it is known whether there is one. */
private class Narration {
    var settled by mutableStateOf(false)
    var narrator by mutableStateOf<Narrator?>(null)
    var refused by mutableStateOf<String?>(null)

    val problem
        get() = refused ?: narrator?.problem
}

@Composable
private fun rememberNarration(
    machine: MachineSessions,
    player: ProofPlayer,
    scope: CoroutineScope,
): Narration {
    val reader = LocalReadAloud.current
    val narration = remember(player) { Narration() }
    val on = machine.proofSound.on
    LaunchedEffect(player, reader, on) {
        narration.refused = null
        if (!on || reader == null) {
            narration.settled = true
            return@LaunchedEffect
        }
        val sound = reader.player
        sound.stop()
        val voice =
            try {
                reader.voice(machine.machineId)?.voice
            } catch (failure: ReadingFailed) {
                narration.refused = failure.message
                narration.settled = true
                return@LaunchedEffect
            }
        if (voice == null) {
            narration.refused = NO_VOICE
            narration.settled = true
            return@LaunchedEffect
        }
        val narrator = Narrator(voice, sound.output(), scope, reader.settings.choice.speed)
        try {
            narration.narrator = narrator
            player.narrator = narrator
            narration.settled = true
            snapshotFlow { player.playing }
                .collect { playing ->
                    if (!playing) sound.turn.leave()
                    else if (sound.turn.take(player::pause) {}) narration.refused = null
                    else {
                        narration.refused = NO_SOUND
                        player.narrator = null
                    }
                }
        } finally {
            player.narrator = null
            narration.narrator = null
            narrator.close()
            sound.turn.leave()
        }
    }
    return narration
}
