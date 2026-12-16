package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFocusRequest
import android.media.AudioManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.dictation.Microphone
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Starts a voice conversation in the session, asking for the microphone first. */
@Composable
internal fun TalkButton(
    composer: ComposerState,
    connection: Connected,
    speaker: () -> Speaker = rememberPhoneSpeaker(),
) {
    val context = LocalContext.current
    val voice = LocalVoice.current
    fun begin() {
        if (composer.conversation != null) return
        if (!composer.draft.text.isBlank() || composer.draft.attachments.isNotEmpty()) {
            composer.failure = "Send or clear the message before a voice conversation."
            return
        }
        val microphone: Microphone =
            composer.machine.microphone
                ?: AndroidMicrophone(context.applicationContext, echoCancelled = true)
        val conversation =
            VoiceConversation(
                composer,
                connection,
                microphone,
                speaker(),
                { voice.pauseMs },
                { voice.firstPart },
            )
        composer.conversation = conversation
        conversation.start()
    }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            if (it) begin()
            else composer.failure = "Whaleshark needs the microphone for a voice conversation."
        }
    IconAction(LineIcons.audioLines, "Talk with the agent", "talk") {
        if (
            composer.machine.microphone == null &&
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                    PackageManager.PERMISSION_GRANTED
        )
            launcher.launch(Manifest.permission.RECORD_AUDIO)
        else begin()
    }
}

@Composable
private fun rememberPhoneSpeaker(): () -> Speaker {
    val context = LocalContext.current
    return remember(context) { { PhoneSpeaker(context) } }
}

/** What the conversation is doing, and the way to end it. */
@Composable
internal fun ConversationBar(conversation: VoiceConversation) {
    val context = LocalContext.current
    DisposableEffect(conversation) {
        val audio = context.getSystemService(AudioManager::class.java)
        val focus =
            AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setOnAudioFocusChangeListener { change ->
                    if (change < 0) conversation.interrupt(SOUND_TAKEN_LINE)
                }
                .build()
        if (audio?.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_FAILED)
            conversation.interrupt(SOUND_TAKEN_LINE)
        onDispose {
            audio?.abandonAudioFocusRequest(focus)
            conversation.left()
        }
    }
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .background(colors.secondaryContainer, MaterialTheme.shapes.large)
            .padding(start = 16.dp, end = 4.dp)
            .heightIn(min = 56.dp)
            .testTag("conversation"),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        val phase = conversation.phase
        val level = if (phase == TalkPhase.LISTENING) conversation.level else 0f
        Box(
            Modifier.size(12.dp + 12.dp * (level * 8).coerceAtMost(1f))
                .background(colors.primary, CircleShape)
        )
        Column(Modifier.weight(1f)) {
            Text(
                phase.words,
                Modifier.testTag("conversation-phase"),
                color = colors.onSecondaryContainer,
                style = MaterialTheme.typography.bodyLarge,
            )
            conversation.note?.let {
                Text(it, color = colors.error, style = MaterialTheme.typography.bodyMedium)
            }
        }
        Action("End", "conversation-end") { conversation.end() }
    }
}
