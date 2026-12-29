package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_NAMES
import io.github.wilsonwan.whaleshark.protocol.MissionOpening
import io.github.wilsonwan.whaleshark.protocol.StandIn
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val MAKE_A_PLAN =
    "Let us make a plan for this project. First ask me what you need to know. Then suggest the first pieces of work. Do not start anything yet."
private const val COLLECT_IDEAS =
    "Help me collect ideas for this project. Ask me one question at a time."

/** What the chat of a project that was just made does when it opens. */
internal class ChatStart(val project: String, val words: List<String>)

/** What a press on a starting point does. */
internal class GreetingDoors(
    /** Puts words into the message box and never sends them. */
    val write: (String) -> Unit,
    /** Null while no folder can be added. */
    val addFolder: (() -> Unit)?,
)

/** What the app says at the beginning of the chat of a project. No agent writes it. */
internal data class Greeting(
    val name: String,
    val opening: MissionOpening,
    val hasGoal: Boolean,
    val archived: Boolean,
) {
    val words: String
        get() {
            val called = "“${revealHidden(name).text}”"
            val write = "Write what you want to do, one thing or a whole list."
            val ways = if (archived) "" else " Here are some ways to begin."
            return when {
                opening == MissionOpening.BEGINS ->
                    "$called begins with a suggestion. The coordinator first looks at the goal and the folders and suggests where to begin. It starts nothing before you say so, and you can write at any time."
                hasGoal ->
                    "$called is ready, and its goal is saved. The coordinator reads it with your first message. $write$ways"
                else -> "$called is ready. $write$ways"
            }
        }
}

/** The beginning of a chat with a coordinator. */
internal class ChatBeginning(
    /** Whether it is known if there is a [greeting]. */
    val known: Boolean,
    val greeting: Greeting? = null,
    /** Whether the chat was just made here, so that its beginning is there before it is read. */
    val fresh: Boolean = false,
    val read: () -> Unit = {},
    val doors: GreetingDoors? = null,
) {
    val shown: (@Composable () -> Unit)? =
        if (greeting != null && doors != null) ({ GreetingText(greeting, doors) }) else null
}

/**
 * Whether the project [id] greets, which only its server knows. It is asked once, and again after a
 * change while it has no goal. [row] is what the directory has of the project.
 */
@Composable
internal fun rememberBeginning(
    sessions: MachineSessions,
    id: String,
    row: EntityData.Mission?,
    connection: Connected?,
    doors: GreetingDoors,
): ChatBeginning {
    val book = sessions.missions
    val desk = book.desk(id)
    val mission = desk.mission
    val able = connection != null && MISSION_NAMES in connection.features
    val aimless = mission?.opening != null && StandIn.GOAL in mission.standIn
    val old = row != null && mission != null && row.updatedAt > mission.updatedAt
    if (able && (mission == null || aimless && old))
        DisposableEffect(book, id) { onDispose(book.open(id)) }
    val current by rememberUpdatedState(doors)
    val canAdd = doors.addFolder != null
    val steady =
        remember(canAdd) {
            GreetingDoors(
                write = { current.write(it) },
                addFolder = if (canAdd) ({ current.addFolder?.invoke() }) else null,
            )
        }
    val now = desk.beginning(row, steady) ?: ChatBeginning(known = !able || desk.failure != null)
    // The same object while nothing in it changes: the chat draws all of itself for another one.
    return remember(desk, steady, now.known, now.greeting, now.fresh) { now }
}

/** Null while the server has not said it. */
internal fun MissionDesk.beginning(row: EntityData.Mission?, doors: GreetingDoors): ChatBeginning? {
    val mission = mission ?: return null
    val opening = mission.opening ?: return ChatBeginning(known = true)
    return ChatBeginning(
        known = true,
        Greeting(
            row?.title ?: mission.plan.title,
            opening,
            StandIn.GOAL !in mission.standIn,
            (row?.archivedAt ?: mission.archivedAt) != null,
        ),
        fresh,
        ::chatRead,
        doors,
    )
}

/**
 * What a chat with a coordinator begins with. When it opens after its project was made, the message
 * box takes the keyboard once.
 */
@Composable
internal fun chatBeginning(
    sessions: MachineSessions,
    session: String,
    mission: String,
    row: EntityData.Mission?,
    connection: Connected?,
    addFolder: (() -> Unit)?,
): ChatBeginning {
    val composer = sessions.composer?.takeIf { it.id == session }
    fun write(words: String) {
        if (composer == null) return
        if (words !in composer.draft.text) composer.suggest(words)
        composer.wantsFocus = true
    }
    val start = sessions.missions.chatStart?.takeIf { it.project == mission }
    LaunchedEffect(composer, start) {
        if (composer == null || start == null) return@LaunchedEffect
        start.words.forEach(::write)
        composer.wantsFocus = true
        sessions.missions.chatStart = null
    }
    return rememberBeginning(
        sessions,
        mission,
        row,
        connection,
        GreetingDoors(::write, addFolder.takeIf { connection != null }),
    )
}

/** Stands on the page like an answer, and is no message. */
@Composable
private fun GreetingText(greeting: Greeting, doors: GreetingDoors) =
    Column(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("project-greeting"),
        Arrangement.spacedBy(12.dp),
    ) {
        MessageText { Text(greeting.words, style = MaterialTheme.typography.bodyLarge) }
        if (greeting.archived) return@Column
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Start("Make a plan", LineIcons.listChecks, "greeting-plan") { doors.write(MAKE_A_PLAN) }
            Start("Add a folder", LineIcons.folderPlus, "greeting-folder", doors.addFolder)
            Start("Collect ideas", LineIcons.lightbulb, "greeting-ideas") {
                doors.write(COLLECT_IDEAS)
            }
        }
    }

@Composable
private fun Start(label: String, icon: ImageVector, tag: String, press: (() -> Unit)?) =
    Action(label, tag, enabled = press != null, look = Look.TONAL, icon = icon) { press?.invoke() }

/** The greeting where the list of messages is not there yet, at the place that it has in it. */
@Composable
internal fun FreshGreeting(greeting: @Composable () -> Unit) =
    Column(
        Modifier.fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 12.dp)
    ) {
        greeting()
    }
