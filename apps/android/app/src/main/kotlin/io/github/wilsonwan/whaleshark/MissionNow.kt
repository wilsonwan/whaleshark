package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionAsk
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val ROOM_FOR_REQUEST = 0.7f

/** A session of a project that waits for an answer. */
private class AskingSession(val id: String, val session: EntityData.Session) {
    val part = session.mission?.part
    val at = session.request?.at ?: session.lastActivity
}

private fun MissionView.asking(): List<AskingSession> =
    source.directory.entities.values
        .mapNotNull { entity ->
            (entity.data as? EntityData.Session)
                ?.takeIf {
                    it.mission?.id == id &&
                        it.state == SessionState.NEEDS_YOU &&
                        it.archivedAt == null
                }
                ?.let { AskingSession(entity.id, it) }
        }
        .sortedBy { it.at }

private fun MissionView.partTitle(id: String?) = detail.parts.find { it.id == id }?.title

internal fun LazyListScope.now(view: MissionView) {
    val asking = view.asking()
    val askingParts = asking.mapTo(HashSet()) { it.part }
    val (working, others) =
        view.detail.parts
            .filter { it.state != PartState.DONE && it.id !in askingParts }
            .partition { it.state != PartState.NEXT }
    val asks = view.detail.asks
    if (asking.isEmpty() && asks.isEmpty() && working.isEmpty() && others.isEmpty())
        return nothing(if (view.row.reached) "Nothing is left to do." else "Nothing is going on.")
    if (asking.isNotEmpty() || asks.isNotEmpty()) heading("Needs you")
    items(asking, { "asking-${it.id}" }, { "asking" }) { one ->
        if (one.id == view.row.session)
            ItemRow(
                "The coordinator asks for something",
                "project-coordinator-asks",
                null,
                waiting(one.at, view.now),
                view.doors.chat?.let { { it(null) } },
            )
        else SessionAsks(view, one)
    }
    items(asks, { "ask-${it.id}" }, { "ask" }) { AskRow(view, it) }
    fun parts(title: String, parts: List<MissionPart>) {
        if (parts.isEmpty()) return
        heading(title)
        items(parts, { "part-${it.id}" }, { "part" }) { part ->
            val session = view.session(part.session)
            ItemRow(
                part.title,
                "part-${part.id}",
                part.tone(session),
                part.words(session, view.now),
                view.opens(part.session),
            )
        }
    }
    parts("Working", working)
    parts("Next", others)
}

/** The request of a session of the project, which is answered here. */
@Composable
private fun SessionAsks(view: MissionView, asking: AskingSession) {
    val sessions = view.sessions
    val connection = view.source.connected
    val epoch = view.source.directory.cursor?.epoch
    val summary = asking.session.request
    val title = view.partTitle(asking.part) ?: asking.session.title
    val row = view.source.directory.session(asking.id)?.let(view.source.directory::sessionRow)
    ItemRow(
        title,
        "asking-${asking.id}",
        null,
        waiting(asking.at, view.now),
        view.opens(asking.id),
    )
    if (epoch == null || summary == null || row == null) return
    val controls = remember(sessions, asking.id, epoch) { sessions.composerFor(asking.id, epoch) }
    val request = controls.request?.takeIf { it.summary == summary }
    DisposableEffect(controls) {
        controls.onOverview = true
        onDispose {
            controls.onOverview = false
            if (sessions.composer !== controls) controls.request?.leave()
        }
    }
    LaunchedEffect(controls, summary, request, connection) {
        val shown = request ?: PendingRequest(controls, summary).also { controls.request = it }
        shown.connect(connection)
    }
    if (request == null || connection == null || request.closed) return
    val agent = row.agentName(sessions.agents)
    val ask = Ask(request, connection, agent)
    val room = LocalWindowInfo.current.containerDpSize.height * ROOM_FOR_REQUEST
    key(request) {
        if (summary.kind == "secret")
            SecretSheet(request, view.source.state, agent, row.project, view.source.name)
        Column {
            if (request.collapsed) RequestLine(ask) { request.collapsed = false }
            else RequestPanel(ask, room) { request.collapsed = true }
        }
    }
}

/** A question of the coordinator, or a result to look at. */
@Composable
private fun AskRow(view: MissionView, ask: MissionAsk) {
    var words by rememberSaveable(ask.id) { mutableStateOf("") }
    val part = view.detail.parts.find { it.id == ask.part }
    val look = view.opens(ask.session ?: part?.session.takeIf { ask.look })
    val canAnswer = view.able && view.row.archivedAt == null
    fun answer(text: String?) = view.desk.act(Missions.answer(view.id, ask.id, text))
    ItemRow(
        ask.text,
        "ask-${ask.id}",
        null,
        listOfNotNull(part?.title, waiting(ask.at, view.now)).joinToString(" · "),
    ) {
        FlowRow(
            Modifier.padding(top = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (look != null)
                Action(
                    "Look",
                    "ask-look-${ask.id}",
                    look = if (ask.look) Look.FILLED else Look.TONAL,
                    onClick = look,
                )
            for ((index, choice) in ask.choices.withIndex()) Action(
                choice,
                "ask-choice-${ask.id}-$index",
                enabled = canAnswer,
                look = if (index == 0 && !ask.look) Look.FILLED else Look.TONAL,
            ) {
                answer(choice)
            }
            if (ask.look && ask.choices.isEmpty())
                Action(
                    "Looks good",
                    "ask-good-${ask.id}",
                    enabled = canAnswer,
                    look = Look.TONAL,
                ) {
                    answer(if (ask.blocks) "Looks good" else null)
                }
        }
        val hint = if (ask.look) "What should be different?" else "Your answer"
        val written = words.trim()
        val fits = written.codePointCount(0, written.length) <= MissionLimits.ANSWER
        OutlinedTextField(
            words,
            { words = it },
            Modifier.fillMaxWidth().padding(top = 4.dp).testTag("ask-words-${ask.id}").semantics {
                contentDescription = "$hint ${ask.text}"
            },
            placeholder = { Text(hint) },
            trailingIcon =
                if (written.isEmpty()) null
                else
                    ({
                        IconAction(
                            LineIcons.arrowUp,
                            "Send",
                            "ask-send-${ask.id}",
                            enabled = canAnswer && fits,
                        ) {
                            answer(written)
                        }
                    }),
            supportingText = if (fits) null else ({ Text("The answer is too long.") }),
            isError = !fits,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            maxLines = 6,
        )
    }
}
