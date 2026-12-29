package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MISSION_RULE_CHANGES
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.RulesChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

private const val DISABLED_ALPHA = 0.38f

/** What the chat of the project [mission] can do about the changes of its rules. */
@Stable
internal class ChatRules(
    private val machine: MachineSessions,
    private val mission: String,
    val show: () -> Unit,
) {
    /**
     * Whether a change can be undone here, as far as that was heard before the computer went away.
     */
    var undoes by mutableStateOf(false)
        private set

    private val undoing = mutableStateMapOf<String, Undoing>()

    init {
        observe()
    }

    fun observe() {
        val features = machine.connection?.features
        val able = if (features == null) undoes else MISSION_RULE_CHANGES in features
        val row = machine.shownDirectory().mission(mission)
        undoes = able && row != null && row.archivedAt == null
    }

    fun of(change: String) = undoing[change]

    fun undo(change: String) {
        val connection = machine.connection ?: return
        if (undoing[change]?.goesOn == true) return
        undoing[change] = Undoing(goesOn = true)
        machine.scope.launch {
            val call = Missions.undoRules(mission, change)
            undoing[change] =
                when (val result = machine.actions.missions(connection, call)) {
                    is SessionResult.Success -> Undoing(done = true)
                    is SessionResult.Failure ->
                        Undoing(problem = if (result.replyLost) MISSION_LOST else result.message)
                }
        }
    }
}

internal data class Undoing(
    val goesOn: Boolean = false,
    val done: Boolean = false,
    val problem: String? = null,
)

/**
 * Says that the coordinator changed the rules of its project. In the chat of the project it leads
 * to them and takes the change back.
 */
@Composable
internal fun RulesLine(id: String, rules: RulesChange) {
    val threads = LocalChatThreads.current
    val chat = threads?.rules
    val undoing = chat?.of(rules.change)
    val undone = rules.undone || undoing?.done == true
    var opened by rememberSaveable { mutableStateOf(false) }
    val words: @Composable () -> Unit = {
        LineWords(
            if (undone) "Change of the rules undone" else "Rules changed",
            "rules-changed",
            { opened = !opened },
            Modifier.semantics {
                stateDescription = opened.words
                if (undoing?.done == true) liveRegion = LiveRegionMode.Polite
            },
        )
    }
    val buttons: @Composable () -> Unit = {
        if (chat != null) {
            RulesButton("Show", "Show the rules", "show-rules", onClick = chat.show)
            if (!undone && chat.undoes)
                RulesButton(
                    "Undo",
                    "Undo the change of the rules",
                    "undo-rules",
                    enabled = !threads.still && undoing?.goesOn != true,
                ) {
                    chat.undo(rules.change)
                }
        }
    }
    val below = LocalDensity.current.fontScale > LARGE_TEXT
    Column(
        Modifier.fillMaxWidth().testTag("item-$id"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Side(Modifier.weight(1f))
            if (below) words()
            else
                FlowRow(horizontalArrangement = Arrangement.Center) {
                    words()
                    buttons()
                }
            Side(Modifier.weight(1f))
        }
        if (below) Row { buttons() }
        if (!undone) undoing?.problem?.let { MessageLine(it, TextAlign.Center) }
        if (opened)
            Surface(
                Modifier.fillMaxWidth().padding(vertical = 4.dp),
                MaterialTheme.shapes.medium,
                MaterialTheme.colorScheme.surfaceContainer,
            ) {
                Column(Modifier.padding(16.dp), Arrangement.spacedBy(8.dp)) {
                    Lines("Added", rules.added)
                    Lines("Taken out", rules.removed)
                }
            }
    }
}

@Composable
private fun LineWords(
    text: String,
    tag: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    decoration: TextDecoration? = null,
) =
    Box(
        Modifier.clip(MaterialTheme.shapes.small)
            .clickable(enabled, role = Role.Button, onClick = onClick)
            .testTag(tag)
            .sizeIn(minWidth = touchTarget, minHeight = touchTarget)
            .padding(horizontal = 6.dp)
            .then(modifier),
        Alignment.Center,
    ) {
        Text(
            text,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            textDecoration = decoration,
            style = quietText,
        )
    }

@Composable
private fun RulesButton(
    text: String,
    label: String,
    tag: String,
    enabled: Boolean = true,
    onClick: () -> Unit,
) =
    LineWords(
        text,
        tag,
        onClick,
        Modifier.alpha(if (enabled) 1f else DISABLED_ALPHA).semantics {
            contentDescription = label
        },
        enabled,
        TextDecoration.Underline,
    )

/** The broken line beside the words, which takes the room that they leave. */
@Composable
private fun Side(modifier: Modifier) {
    val color = MaterialTheme.colorScheme.outline
    Canvas(modifier.height(1.dp)) {
        val dash = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx()))
        val middle = size.height / 2
        drawLine(
            color,
            Offset(0f, middle),
            Offset(size.width, middle),
            1.dp.toPx(),
            pathEffect = dash,
        )
    }
}

@Composable
private fun Lines(name: String, text: String) {
    if (text.isEmpty()) return
    Column {
        QuietWords(name)
        Selectable { Revealed(text) }
    }
}
