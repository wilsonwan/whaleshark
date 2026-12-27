package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.conflate

private const val SAVE_PAUSE = 300L
private const val RETRY_PAUSE = 2000L

internal class DraftSaving {
    var failed by mutableStateOf(false)
        private set

    suspend fun save(saveLatest: suspend () -> Unit) {
        failed =
            try {
                saveLatest()
                false
            } catch (_: IOException) {
                true
            }
    }

    suspend fun keep(changes: Flow<*>, saveLatest: suspend () -> Unit) {
        changes.conflate().collect {
            do {
                save(saveLatest)
                delay(if (failed) RETRY_PAUSE else SAVE_PAUSE)
            } while (failed)
        }
    }
}
