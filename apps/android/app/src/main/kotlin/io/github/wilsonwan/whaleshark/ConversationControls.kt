package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioFocusRequest
import android.media.AudioManager
import androidx.activity.compose.LocalActivity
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import io.github.wilsonwan.whaleshark.dictation.Microphone

/**
 * What starts a voice conversation in the message box. It asks for the microphone first. The
 * [begin] is as in [VoiceConversation].
 */
@Composable
internal fun rememberTalk(owner: Dictated, begin: () -> Boolean = { false }): () -> Unit {
    val newest by rememberUpdatedState(begin)
    val activity = LocalActivity.current as? LifecycleOwner
    val context = LocalContext.current
    val open = LocalOpenSettings.current
    val voice = LocalVoice.current
    val reading = LocalReadAloud.current
    fun talk() {
        val connection = owner.machine.connection ?: return
        if (owner.conversation != null) return
        if (!owner.draft.text.isBlank() || owner.draft.attachments.isNotEmpty()) {
            owner.failure = "Send or clear the message before a voice conversation."
            return
        }
        val microphone: Microphone =
            owner.machine.microphone
                ?: AndroidMicrophone(context.applicationContext, echoCancelled = true)
        fun inSight() =
            activity?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) != false
        owner.machine.dictation.prepareConversation(
            owner,
            connection,
            owner.machine.speaker?.invoke() ?: PhoneSpeaker(context),
            reading?.settings?.choice ?: ReadAloudChoice(),
            ::inSight,
        ) { speaker ->
            val conversation =
                VoiceConversation(
                    owner,
                    connection,
                    microphone,
                    speaker,
                    { voice.pauseMs },
                    { voice.firstPart },
                    { open("dictation") },
                    ::inSight,
                    { newest() },
                )
            owner.conversation = conversation
            conversation.start()
        }
    }
    WhenReady(owner, conversation = true, ::talk)
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            if (it) talk()
            else owner.failure = "Whaleshark needs the microphone for a voice conversation."
        }
    return {
        if (
            owner.machine.microphone == null &&
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                    PackageManager.PERMISSION_GRANTED
        )
            launcher.launch(Manifest.permission.RECORD_AUDIO)
        else talk()
    }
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
        val unplugged =
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) =
                    conversation.interrupt(HEADPHONES_LINE)
            }
        context.registerReceiver(
            unplugged,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            Context.RECEIVER_NOT_EXPORTED,
        )
        onDispose {
            context.unregisterReceiver(unplugged)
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
