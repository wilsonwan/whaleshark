package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.LibraryLimits
import io.github.wilsonwan.whaleshark.protocol.LibraryRoom
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val NO_FILES = "There are no files in what you chose."
private const val WORKS_IN_FOLDER =
    "To let threads work in the folder itself, choose “A folder on the computer” with the plus."

/** What a project can have where no server was asked. */
private val room =
    LibraryRoom(
        LibraryLimits.FILES.toLong(),
        LibraryLimits.FOLDERS.toLong(),
        LibraryLimits.BYTES,
        ProtocolLimits.MAX_FILE_BYTES.toLong(),
    )

/** A file that the form of a new project holds, or the copy of a whole [folder]. */
@Immutable
internal class DraftRow(
    val name: String,
    val picks: List<LibraryPick<OpenFile>>,
    val folder: Boolean,
    val leftOut: Int,
) {
    val size = picks.sumOf { it.size ?: 0 }
}

/** Some of what was chosen last is in the form already. */
internal class DraftQuestion(val chosen: LibraryChosen, val choice: LibraryChoice<OpenFile>) {
    val others
        get() = choice.ready.size > choice.taken.size
}

private fun topOf(path: String) = path.substringBefore('/')

/** The files for a project that is not made yet. They stay on the phone until it is. */
@Stable
internal class MissionDraftFiles {
    var picks by mutableStateOf(emptyList<LibraryPick<OpenFile>>())
        private set

    /** How much was left out of each copied folder, by its name. */
    private var leftOut by mutableStateOf(emptyMap<String, Int>())

    val rows by derivedStateOf {
        picks
            .groupBy { topOf(it.path) }
            .map { (name, own) ->
                DraftRow(name, own, folder = '/' in own.first().path, leftOut[name] ?: 0)
            }
    }

    /** Why some of what was chosen is not here. */
    val refusals = mutableStateListOf<String>()

    /** Whether a choice is being looked through. */
    var looking by mutableStateOf(false)
        private set

    var question by mutableStateOf<DraftQuestion?>(null)
        private set

    /** Whether the project is to be made as soon as the choice was looked through. */
    var sends by mutableStateOf(false)

    /** What a screen reader says next. */
    var said by mutableStateOf("")
        private set

    private var job: Job? = null
    private var turn = 0

    val empty
        get() = picks.isEmpty() && !looking

    /** Looks at what was chosen with [read], and takes it. */
    fun choose(scope: CoroutineScope, read: suspend (LibraryRoom) -> LibraryChosen) {
        if (looking || question != null) return
        looking = true
        val own = ++turn
        job = scope.launch {
            try {
                val chosen = read(room)
                if (own == turn) offer(chosen)
            } finally {
                if (own == turn) looking = false
            }
        }
    }

    /** Leaves out what is not looked through yet. */
    fun stop() {
        turn++
        job?.cancel()
        looking = false
        sends = false
    }

    private fun refuse(reason: String) {
        refusals += reason
        said = reason
        sends = false
    }

    private val places
        get() = picks.map { LibraryPlace(it.path, it.size ?: 0, folder = false) }

    private fun offer(chosen: LibraryChosen) {
        if (chosen.picks.isEmpty() && chosen.refused.isEmpty()) return refuse(NO_FILES)
        val choice = checkChoice(chosen.picks, places, room)
        (chosen.refused + choice.refused).forEach { refuse(it.reason) }
        if (choice.ready.isEmpty() || !fits(choice.ready, chosen)) return
        if (choice.taken.isEmpty()) return take(choice.ready, chosen)
        question = DraftQuestion(chosen, choice)
        sends = false
    }

    private fun fits(picks: List<LibraryPick<OpenFile>>, chosen: LibraryChosen): Boolean {
        val problem = roomProblem(picks, places, room) ?: return true
        refuse(if (chosen.fromFolder) "$problem $WORKS_IN_FOLDER" else problem)
        return false
    }

    fun cancelQuestion() {
        question = null
    }

    fun answer(replace: Boolean) {
        val asked = question ?: return
        question = null
        val (ready, taken) = asked.choice.run { ready to taken }
        val picks = if (replace) ready else ready.filter { it.path !in taken }
        if (picks.isNotEmpty() && fits(picks, asked.chosen)) take(picks, asked.chosen)
    }

    private fun take(next: List<LibraryPick<OpenFile>>, chosen: LibraryChosen) {
        val byPath = next.associateBy { it.path }
        val known = picks.mapTo(HashSet()) { it.path }
        picks = picks.map { byPath[it.path] ?: it } + next.filter { it.path !in known }
        if (chosen.fromFolder && chosen.leftOut > 0) {
            val name = topOf(next.first().path)
            leftOut = leftOut + (name to maxOf(chosen.leftOut, leftOut[name] ?: 0))
        }
        said =
            if (next.size == 1) "Added ${nameOf(next.first().path)}" else "Added ${next.size} files"
    }

    fun takeOut(row: DraftRow) {
        picks = picks.filter { topOf(it.path) != row.name }
        leftOut = leftOut - row.name
    }
}
