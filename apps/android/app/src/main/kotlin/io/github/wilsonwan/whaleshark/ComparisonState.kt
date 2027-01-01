package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.UUID
import kotlinx.coroutines.launch

internal data class ComparisonReport(
    val id: String,
    val server: String?,
    val message: KeptMessage,
    val names: List<String>,
    val call: SessionCall<ComparisonResult>,
    val results: List<ComparisonEntry>? = null,
    val error: String? = null,
)

internal class ComparisonState(private val form: NewSessionState, private val key: DraftKey) {
    private val machine
        get() = form.machine

    var rows by mutableStateOf<List<ModelRef>?>(null)
        private set

    val reports = mutableStateListOf<ComparisonReport>()
    private val names = mutableMapOf<ModelRef, String>()

    fun begin(current: ModelRef?, name: String?) {
        rows = listOfNotNull(current?.takeIf { it.model != null })
        if (current != null && name != null) names[current] = name
        form.worktree.comparing = true
    }

    fun leave() {
        rows = null
        form.worktree.comparing = false
    }

    fun toggle(ref: ModelRef, name: String) {
        val chosen = rows ?: return
        if (ref.model == null) return
        if (ref in chosen) rows = chosen - ref
        else if (chosen.size < 4) {
            names[ref] = name
            rows = chosen + ref
        }
    }

    fun problem(connection: Connected?, choices: StartChoices): String? {
        val selected = rows ?: return null
        return when {
            connection == null || MODEL_COMPARISON !in connection.features ->
                "Choose a connected computer that supports model comparison."
            choices.draft.chips.isNotEmpty() ->
                "Only text can be shared across models. Remove attachments to compare."
            choices.project?.id == null ||
                choices.project.id == NO_FOLDER ||
                form.worktree.failure != null ->
                "Choose a Git folder with a first commit to compare models."
            form.worktree.bases?.needsFirstCommit == true ->
                "Make the first commit before comparing models."
            selected.size < 2 -> "Choose two to four models to compare."
            choices.base == null || !form.worktree.ready -> "Choose a Git base to compare models."
            else -> null
        }
    }

    fun start(connection: Connected, sent: StartChoices): Boolean {
        val selected = rows ?: return false
        if (problem(connection, sent) != null) return false
        val id = UUID.randomUUID().toString()
        val choices = selected.map {
            val same = it.agent == sent.agent?.id && it.model == sent.choice.model
            ComparisonChoice(
                it.agent,
                checkNotNull(it.model),
                sent.mode ?: PermissionMode.ASK,
                sent.choice.level.takeIf { same },
                same && sent.choice.fast,
            )
        }
        val call =
            startComparison(
                id,
                checkNotNull(sent.project?.id),
                checkNotNull(sent.base),
                sent.draft.message,
                choices,
            )
        val kept = machine.drafts.keepComparison(key, sent.draft)
        if (kept == null) {
            form.failure = "Could not keep this task. Recover a saved message first."
            return false
        }
        form.input.invalidatePicker()
        form.failure = null
        val report =
            ComparisonReport(
                id,
                machine.link.directory.snapshot.value.server,
                kept,
                selected.map { it.agent + " / " + (names[it] ?: it.model) },
                call,
            )
        reports.add(0, report)
        run(connection, report)
        return true
    }

    fun run(connection: Connected, report: ComparisonReport) {
        val index = reports.indexOf(report)
        if (index < 0) return
        val directory = machine.link.directory.snapshot.value
        if (
            MODEL_COMPARISON !in connection.features ||
                machine.connection !== connection ||
                directory.cursor == null ||
                directory.server != report.server
        ) {
            reports[index] =
                report.copy(error = "Reconnect to the computer that started this comparison.")
            return
        }
        val pending = report.copy(error = null)
        reports[index] = pending
        machine.scope.launch {
            if (!machine.drafts.saveCurrent(key)) {
                val at = reports.indexOf(pending)
                if (at >= 0)
                    reports[at] =
                        pending.copy(
                            error = "Could not save the task on this device. Nothing was sent."
                        )
                return@launch
            }
            val response = machine.actions.write(connection) { send(report.call) }
            val result =
                when (response) {
                    is SessionResult.Success -> {
                        val entries = response.value.results
                        if (entries.size != report.names.size)
                            pending.copy(error = "The computer returned an incomplete answer.")
                        else {
                            if (entries.all { it.state == "started" })
                                machine.drafts.finishComparison(key, report.message)
                            pending.copy(results = entries)
                        }
                    }
                    is SessionResult.Failure -> pending.copy(error = response.displayMessage())
                    null -> pending.copy(error = "Connection lost.")
                }
            val at = reports.indexOf(pending)
            if (at >= 0) reports[at] = result
        }
    }

    val saved
        get() =
            machine.drafts.kept(key).filter { message ->
                reports.none { it.message == message && it.results == null && it.error == null }
            }

    fun restore(message: KeptMessage) = machine.drafts.finishComparison(key, message, true)

    fun open(
        report: ComparisonReport,
        result: ComparisonEntry,
        recover: Boolean,
        show: () -> Unit,
    ) {
        val id = result.session ?: return
        val directory = machine.link.directory.snapshot.value
        val epoch = directory.cursor?.epoch
        if (epoch == null || directory.server != report.server || directory.session(id) == null) {
            form.failure = "Wait for this session to appear on the connected computer."
            return
        }
        if (recover) {
            val composer = machine.composerFor(id, epoch)
            if (!composer.draft.empty || composer.reserved || composer.busy(Operation.SEND)) {
                form.failure = "This session already has a draft. Your message is still saved here."
                return
            }
            composer.draft = report.message.body.draft()
            composer.failure = result.error?.message
        }
        form.openComparison(id)
        show()
    }
}
