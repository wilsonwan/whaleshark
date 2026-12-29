package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow

/**
 * How the person left the list of projects. It is kept above the list, which moves to another place
 * in the window when that gets wider.
 */
@Stable
internal class MissionListState(var index: Int = 0, var offset: Int = 0) {
    companion object {
        val saver =
            listSaver<MissionListState, Any?>(
                save = { listOf(it.index, it.offset) },
                restore = { (index, offset) -> MissionListState(index as Int, offset as Int) },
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
