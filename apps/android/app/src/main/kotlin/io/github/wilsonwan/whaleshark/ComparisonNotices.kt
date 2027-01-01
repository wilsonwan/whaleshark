package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MODEL_COMPARISON
import io.github.wilsonwan.whaleshark.protocol.PermissionMode

@Composable
internal fun ComparisonNotices(
    state: ComparisonState,
    connection: Connected?,
    choices: StartChoices,
    held: Boolean,
    show: () -> Unit,
) {
    if (state.rows != null) {
        MessageLine("New worktree for each model")
        MessageLine("Permissions · " + (choices.mode ?: PermissionMode.ASK).wire.modeName())
        state.problem(connection, choices)?.let { MessageLine(it) }
        Action("Use one model", "compare-leave", enabled = !held) { state.leave() }
    }
    for (report in state.reports) {
        MessageLine(
            "Compare ${report.id.take(8)} · " + revealHidden(report.message.body.text.take(64)).text
        )
        val results = report.results
        when {
            report.error != null -> {
                MessageLine(report.error + " Check the result before sending again.")
                if (connection != null && MODEL_COMPARISON in connection.features)
                    QuietAction("Check results", "compare-check-${report.id}") {
                        state.run(connection, report)
                    }
            }
            results == null -> MessageLine("Starting ${report.names.size} sessions…")
            else -> {
                val count = results.count { it.session != null }
                MessageLine("$count of ${results.size} sessions started")
                results.forEachIndexed { index, result ->
                    val name = report.names[index]
                    val session = result.session
                    if (session != null) {
                        QuietAction("Open $name", "compare-open-$session") {
                            state.open(report, result, false, show)
                        }
                        if (result.state == "not-sent")
                            QuietAction("Recover message in $name", "compare-recover-$session") {
                                state.open(report, result, true, show)
                            }
                    } else MessageLine(name)
                    result.error?.let { MessageLine(revealHidden(it.message).text) }
                }
                QuietAction("Dismiss results", "compare-dismiss-${report.id}") {
                    state.reports.remove(report)
                }
            }
        }
    }
    for (message in state.saved) {
        Action(
            "Recover task · " + revealHidden(message.body.text.take(40)).text,
            "compare-restore-${message.at}",
            enabled = choices.draft.empty && !held,
        ) {
            state.restore(message)
        }
    }
}
