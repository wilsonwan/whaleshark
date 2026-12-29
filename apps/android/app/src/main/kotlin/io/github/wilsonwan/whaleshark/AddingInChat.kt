package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot

private const val TAG = "adding-in-chat"

private fun wereAdded(added: Int, total: Int) =
    "$added of ${filesCounted(total.toLong())} ${if (added == 1) "was" else "were"} added."

private fun notAdded(count: Int, total: Int) =
    when {
        count == 0 -> "Nothing was added."
        total <= 1 -> "1 file was not added."
        else -> "$count of $total files ${if (count == 1) "was" else "were"} not added."
    }

/**
 * Says above the message box of a coordinator how far the files of its project are, unless the page
 * of the files does.
 */
@Composable
internal fun AddingInChat(
    sessions: MachineSessions?,
    directory: DirectorySnapshot,
    row: SessionRow?,
    openPage: ((String) -> Unit)?,
) {
    if (sessions == null || directory.coordinatedBy(row) == null) return
    val id = (row?.owner as? MissionOf)?.mission ?: return
    val desk = sessions.library.desk(id)
    if (desk.shown) return
    val adding = desk.adding
    AddingAnnouncement(adding)
    fun show() {
        sessions.missions.desk(id).wantedTab = MissionTab.FILES
        openPage?.invoke(OVERVIEW)
    }
    val question = adding.question
    val failed = adding.failures.sumOf { it.files }
    val waiting = adding.looking && desk.limits == null
    when {
        question != null -> {
            val taken = question.choice.taken.size
            SlimLine(
                if (taken == 1) "1 of these files is here already."
                else "$taken of these files are here already.",
                "Show",
                TAG,
                onClick = ::show,
            )
        }
        adding.current != null ->
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
                SlimLine(
                    if (adding.paused)
                        "Waiting for the connection. ${wereAdded(adding.added, adding.total)}"
                    else "Adding ${adding.position} of ${filesCounted(adding.total.toLong())}",
                    "Show",
                    TAG,
                    onClick = ::show,
                )
                if (!adding.paused)
                    Box(Modifier.padding(horizontal = 16.dp)) { ProgressBar(adding.share) }
            }
        waiting && sessions.link.state.collectAsState().value !is Connected ->
            SlimLine(
                "Waiting for the connection. ${wereAdded(0, adding.offered)}",
                "Show",
                TAG,
                onClick = ::show,
            )
        waiting && desk.failure != null ->
            SlimLine("The files could not be read.", "Show", TAG, onClick = ::show)
        adding.looking ->
            Box(
                Modifier.fillMaxWidth()
                    .heightIn(min = touchTarget)
                    .padding(start = 16.dp, top = 8.dp, end = 16.dp)
                    .testTag(TAG),
                Alignment.CenterStart,
            ) {
                QuietWords("Getting the files ready…")
            }
        adding.failures.isNotEmpty() ->
            SlimLine(
                notAdded(failed, adding.offered),
                "Show",
                TAG,
                dismiss = adding::dismissAll,
                onClick = ::show,
            )
    }
}
