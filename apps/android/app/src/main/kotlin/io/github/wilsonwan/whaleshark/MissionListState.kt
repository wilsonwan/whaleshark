package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow

/**
 * How the person left the list of projects. It is kept above the list, which moves to another place
 * in the window when that gets wider.
 */
@Stable
internal class MissionListState(
    filter: MissionFilter = MissionFilter.ALL,
    search: String? = null,
    selected: List<String> = emptyList(),
    question: MissionQuestion? = null,
    var index: Int = 0,
    var offset: Int = 0,
) {
    var filter by mutableStateOf(filter)

    /** The text of the search, or null while there is none. */
    var search by mutableStateOf(search)
        private set

    /** The keys of the selected projects, in the order in which they were chosen. */
    var selected by mutableStateOf(selected)

    var question by mutableStateOf(question)

    fun toggle(key: String) {
        selected = if (key in selected) selected - key else selected + key
    }

    /** Whether the search was just opened, so that it takes the focus. */
    var startsSearch = false
        private set

    fun openSearch() {
        startsSearch = true
        search = ""
    }

    fun seek(text: String) {
        search = text
    }

    fun searchOpened() {
        startsSearch = false
    }

    fun closeSearch() {
        search = null
    }

    companion object {
        val saver =
            listSaver<MissionListState, Any?>(
                save = {
                    listOf(
                        it.filter.name,
                        it.search,
                        ArrayList(it.selected),
                        with(MissionQuestion.saver) { save(it.question) },
                        it.index,
                        it.offset,
                    )
                },
                restore = { saved ->
                    MissionListState(
                        MissionFilter.valueOf(saved[0] as String),
                        saved[1] as String?,
                        (saved[2] as List<*>).map { it as String },
                        saved[3]?.let(MissionQuestion.saver::restore),
                        saved[4] as Int,
                        saved[5] as Int,
                    )
                },
            )
    }
}

@Composable
internal fun rememberMissionListState() =
    rememberSaveable(saver = MissionListState.saver) { MissionListState() }

/** The scroll state of a list that starts where the person was as soon as it is [filled]. */
@Composable
internal fun MissionListState.rememberRest(filled: Boolean): ListRest {
    val rest = remember(this, filled) { ListRest(LazyListState(index, offset)) }
    if (filled)
        LaunchedEffect(rest) {
            snapshotFlow {
                rest.list.firstVisibleItemIndex to rest.list.firstVisibleItemScrollOffset
            }
                .collect { (first, by) ->
                    index = first
                    offset = by
                }
        }
    return rest
}
