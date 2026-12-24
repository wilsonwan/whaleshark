package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import java.util.Locale

private val pauses = CONVERSATION_PAUSES.map {
    PickEntry("$it", "%.1f seconds".format(Locale.ROOT, it / 1000f))
}

private const val FIRST_PART = "first-part"

private val readings =
    listOf(PickEntry("in-full", "In full"), PickEntry(FIRST_PART, "Only the first part"))

@Composable
internal fun VoiceConversationPage(back: (() -> Unit)?) {
    val voice = LocalVoice.current
    Page("Voice conversation", back, Modifier.testTag("conversation-settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Caption(
                "Talk with a session. It sends what you say when you pause, and reads the answer aloud.",
                Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
            )
            PickRow(
                "Pause that ends a message",
                "conversation-pause",
                pauses,
                "${voice.pauseMs}",
            ) {
                voice.choosePause(it.toInt())
            }
            PickRow(
                "Read answers",
                "conversation-read",
                readings,
                readings[if (voice.firstPart) 1 else 0].id,
                "Never code blocks, tables, steps or tool calls",
            ) {
                voice.chooseFirstPart(it == FIRST_PART)
            }
        }
    }
}
