package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.AddedProject

/** The page that adds a project on one computer, for as long as it is open. */
internal class ProjectAdder(
    machine: MachineSessions,
    /** Whether a new session opens in the project that was added. */
    val opensSession: Boolean,
    typed: String = "",
    /** Gets the folder where it is for something else than a new session. */
    val taken: ((String) -> Unit)? = null,
) {
    val finder =
        ProjectFinder(machine, taken == null).apply { text.setTextAndPlaceCursorAtEnd(typed) }
    val folders = FolderBrowser(machine)

    /** Whether the person goes through all folders of the computer. */
    var looksElsewhere by mutableStateOf(false)

    /** The new project whose folder has no first commit, until the person goes on. */
    var withoutCommit by mutableStateOf<AddedProject?>(null)

    /** The new project whose folder the person has to trust or not. */
    var trusting by mutableStateOf<String?>(null)

    val goesOn
        get() =
            withoutCommit != null || trusting != null || finder.starting || finder.following != null

    /** Leaves the browser of folders where it is open. */
    fun goesBack(): Boolean {
        if (!looksElsewhere || trusting != null) return false
        looksElsewhere = false
        return true
    }
}
