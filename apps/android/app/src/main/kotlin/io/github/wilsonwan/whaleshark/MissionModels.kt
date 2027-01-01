package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

private const val AT_ONCE = 4

internal data class OpenThread(val part: String, val session: String, val name: String)

/** New threads get [agent]. The open [threads] of the same agent have something else. */
internal class ThreadChange(
    val before: MissionAgent,
    val agent: MissionAgent,
    val words: String,
    val threads: List<OpenThread>,
    /** How many open threads work with another agent. */
    val others: Int,
)

internal class FailedThread(val thread: OpenThread, val reason: String)

internal class ThreadModels(private val settings: MissionSettings) {
    private val machine = settings.machine

    var asks by mutableStateOf<ThreadChange?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    var changed by mutableStateOf(0)
        private set

    var failed by mutableStateOf(emptyList<FailedThread>())
        private set

    private var last: MissionAgent? = null
    private var choice = 0

    fun choose(next: MissionAgent, words: String) {
        if (!settings.reachable || settings.archived) return
        val mission = settings.mission ?: return
        choice++
        changed = 0
        failed = emptyList()
        val change = changeTo(settings.worker.value(mission), next, words)
        if (change.threads.isEmpty()) settings.worker.choose(next) else asks = change
    }

    private fun changeTo(before: MissionAgent, next: MissionAgent, words: String): ThreadChange {
        val directory = machine.link.directory.snapshot.value
        val detail = settings.desk.detail
        val threads = linkedMapOf<String, OpenThread>()
        if (detail != null)
            for (thread in missionThreads(detail, directory).threads) {
                val session = thread.own ?: continue
                threads[thread.id] = OpenThread(thread.id, session, thread.title.oneLine())
            }
        for (entity in directory.entities.values) {
            val thread = entity.data as? EntityData.MissionThread ?: continue
            val session = thread.session ?: continue
            if (thread.mission == settings.id)
                threads[entity.id] = OpenThread(entity.id, session, thread.title.oneLine())
        }
        val open =
            threads.values
                .mapNotNull { thread ->
                    directory.openSession(thread)?.let { it to thread }
                }
                .distinctBy { it.second.session }
        val (same, others) = open.partition { (session) -> session.agent == next.agent }
        val models = modelsOf(next.agent)
        val wanted = next.choice.effective(models)
        return ThreadChange(
            before,
            next,
            words,
            same
                .filter { (session) -> session.choice.effective(models) != wanted }
                .map { it.second },
            others.size,
        )
    }

    private fun DirectorySnapshot.openSession(thread: OpenThread): EntityData.Session? {
        val session = session(thread.session)?.data as? EntityData.Session ?: return null
        val of = session.mission ?: return null
        if (
            session.parent != null ||
                session.archivedAt != null ||
                session.move.blocksWriting ||
                of.id != settings.id ||
                of.part != thread.part
        )
            return null
        val listed = missionThread(thread.part)
        if (listed != null) {
            if (
                listed.mission != settings.id ||
                    listed.session != thread.session ||
                    listed.resolvedAt != null ||
                    listed.state == MissionThreadState.RESOLVED ||
                    listed.state == MissionThreadState.ARCHIVED
            )
                return null
        } else {
            val part = settings.desk.detail?.parts?.find { it.id == thread.part } ?: return null
            if (
                part.state == PartState.DONE ||
                    part.session != null && part.session != thread.session
            )
                return null
        }
        return session
    }

    private fun modelsOf(agent: String) =
        machine.connection?.let { machine.models.offered(it, agent) }
            ?: machine.models.lastKnown(agent)

    /** The answer to the question, which counts for new threads in both cases. */
    fun answer(also: Boolean) {
        val change = asks ?: return
        asks = null
        val selected = choice
        settings.worker.confirm(change.before, change.agent) {
            if (also) set(change.agent, change.threads, selected)
        }
    }

    fun retry() {
        val next = last ?: return
        val again = failed.map { it.thread }
        if (again.isEmpty() || busy || settings.archived || !settings.reachable) return
        val selected = choice
        failed = emptyList()
        settings.inOrder {
            if (choice == selected && settings.worker.still(next)) set(next, again, selected)
        }
    }

    private suspend fun set(next: MissionAgent, threads: List<OpenThread>, selected: Int) {
        busy = true
        last = next
        try {
            val room = Semaphore(AT_ONCE)
            val results = coroutineScope {
                threads
                    .map { thread -> async { thread to room.withPermit { set(next, thread) } } }
                    .awaitAll()
            }
            if (choice != selected) return
            changed += results.count { it.second is SessionResult.Success }
            failed = results.mapNotNull { (thread, result) ->
                (result as? SessionResult.Failure)?.let {
                    FailedThread(thread, it.missionMessage())
                }
            }
        } finally {
            busy = false
        }
    }

    private suspend fun set(next: MissionAgent, thread: OpenThread): SessionResult<Unit>? {
        val directory = machine.link.directory.snapshot.value
        val session = directory.openSession(thread) ?: return null
        if (settings.archived || session.agent != next.agent) return null
        val models = modelsOf(next.agent)
        if (session.choice.effective(models) == next.choice.effective(models)) return null
        val connection = machine.connection ?: return SessionResult.Failure("Not connected")
        return machine.actions.write(connection) {
            setModel(thread.session, next.model, next.thinkingLevel)
        } ?: SessionResult.Failure("Not connected")
    }
}

private val MissionAgent.choice
    get() = ModelChoice(model, thinkingLevel)

private fun ModelChoice.effective(models: List<AgentModel>): Pair<String?, String?> {
    val running = running(models)
    return (running?.id ?: model) to (level ?: running?.defaultThinkingLevel)
}

/**
 * The model presses of one coordinator, shown at once and sent through its message box in order.
 */
internal class CoordinatorChoices(private val settings: MissionSettings) {
    var pending by mutableStateOf<ModelChoice?>(null)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    private var expected: ModelChoice? = null
    private var last = 0

    fun dismissProblem() {
        problem = null
    }

    fun choose(controls: ComposerState, session: EntityData.Session, next: ModelChoice) {
        if (next == (pending ?: session.choice) || !settings.reachable || settings.archived) return
        if (pending == null) expected = session.choice
        pending = next
        problem = null
        val press = ++last
        val leave = controls.showBeside()
        settings.inOrder { connection ->
            try {
                val now = controls.session()
                val reason =
                    when {
                        connection == null -> "Not connected"
                        settings.archived -> PROJECT_ARCHIVED_LINE
                        now == null ||
                            now.agent != session.agent ||
                            now.choice != expected ||
                            now.archivedAt != null ||
                            now.move.blocksWriting -> SETTING_CONFLICT
                        now.choice == next -> null
                        else -> {
                            val answer = CompletableDeferred<SessionResult<Unit>?>()
                            controls.changeModel(connection, now, next) { answer.complete(it) }
                            when (val result = answer.await()) {
                                is SessionResult.Success -> null
                                is SessionResult.Failure -> result.displayMessage()
                                null -> SETTING_CONFLICT
                            }
                        }
                    }
                if (reason == null) expected = next
                if (press == last) {
                    problem = reason
                    pending = null
                }
            } finally {
                leave()
            }
        }
    }
}

@Composable
internal fun CoordinatorModel(
    settings: MissionSettings,
    directory: DirectorySnapshot,
    connection: Connected?,
    chat: String?,
    enabled: Boolean,
) {
    val sessions = settings.machine
    val entity = chat?.let(directory::session)
    val session = entity?.data as? EntityData.Session
    if (chat == null || session == null) {
        NavRow(
            "Coordinator",
            "settings-coordinator",
            detail = "The coordinator has not started yet.",
            enabled = false,
        ) {}
        return
    }
    val controls =
        remember(sessions, chat, directory.cursor?.epoch) {
            sessions.composerFor(chat, directory.cursor?.epoch)
        }
    DisposableEffect(controls) { onDispose(controls.showBeside()) }
    HoldModels(sessions, session.agent)
    val sheet = remember { AgentSheetState() }
    val choices = controls.agentChoices(session, connection, settings.coordinator)
    val running = Running(choices)
    val able = enabled && connection != null && choices.agent != null && session.archivedAt == null
    NavRow(
        "Coordinator",
        "settings-coordinator",
        detail = choices.agentLabel(running),
        value = running.words,
        enabled = able,
    ) {
        sheet.show()
    }
    if (settings.coordinator.pending != null || choices.busy || choices.switching?.busy == true)
        LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp))
    SettingProblem(choices.failure)
    if (sheet.open && able)
        AgentSheet(choices, running, sheet, options = defaultModel(choices, running, sheet))
}

@Composable
internal fun ThreadsModel(
    source: HomeSource,
    settings: MissionSettings,
    mission: Mission,
    enabled: Boolean,
) {
    val models = settings.models
    val sessions = settings.machine
    AgentRow(
        "Threads",
        "settings-threads",
        source,
        sessions,
        settings.worker.value(mission),
        enabled,
        usesDefault = true,
        folder = mission.plan.folders.firstOrNull()?.let(source.directory::project),
    ) { next ->
        models.choose(next, Running(missionChoices(source, sessions, next, true)).words)
    }
    SettingProblem(settings.worker.problem)
    if (models.busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp))
    if (models.changed > 0)
        SettingNote(
            if (models.changed == 1) "Changed for 1 thread"
            else "Changed for ${models.changed} threads",
            "threads-changed",
        )
    if (models.failed.isNotEmpty())
        Column(Modifier.padding(horizontal = 20.dp).testTag("threads-failed")) {
            for (one in models.failed) MessageLine(
                revealHidden("${one.thread.name}: ${one.reason}").text
            )
            Action("Try again", "threads-again", enabled = enabled, onClick = models::retry)
        }
    models.asks?.let { change ->
        Question(
            { Text(questionFor(change)) },
            stay = "Only new threads",
            go = "Open threads too",
            dismiss = { models.answer(false) },
        ) {
            models.answer(true)
        }
    }
}

private fun questionFor(change: ThreadChange): String {
    val count = change.threads.size
    val threads = if (count == 1) "the open thread" else "the $count open threads"
    val first = if (count == 1) "Its first answer" else "Their first answer"
    val others =
        when (change.others) {
            0 -> null
            1 -> "1 thread with another agent stays as it is."
            else -> "${change.others} threads with another agent stay as they are."
        }
    return listOfNotNull(
            "Use ${change.words} for $threads too?",
            "$first on a new model uses more of your limit, because it reads everything again.",
            others,
        )
        .joinToString("\n\n")
}
