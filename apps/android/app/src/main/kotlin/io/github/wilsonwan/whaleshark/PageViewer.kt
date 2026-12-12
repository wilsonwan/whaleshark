package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.*

internal const val PAGE_REMOVED = "This page was removed to make room."
internal const val UPDATE_SERVER = "Update the server to show pages."

internal sealed interface PageState {
    data object Loading : PageState

    data object Offline : PageState

    data object Removed : PageState

    data object Unsupported : PageState

    class Failed(val message: String) : PageState

    class Stopped(val reason: PageStop) : PageState

    class Ready(val bytes: ByteArray, val scripts: Boolean) : PageState
}

internal class PageViewer(
    private val machine: MachineSessions,
    val store: TimelineStore,
    val id: String,
    title: String,
) {
    var title by mutableStateOf(title)
        private set

    var state by mutableStateOf<PageState>(PageState.Offline)
        private set

    var dismissed by mutableStateOf(false)
    val epoch = machine.link.directory.cursor?.epoch
    private var source: Connected? = null
    private var revision = store.snapshot.value.pages[id]?.rev ?: -1L
    private var read: Job? = null
    private var frame: PageFrame? = null

    private fun current(connection: Connected) =
        machine.connection === connection &&
            machine.selected.value == store.session &&
            machine.timeline.value === store &&
            machine.scope.isActive &&
            machine.link.directory.cursor?.epoch == epoch

    fun acceptsMenu(connection: Connected) = machine.page === this && current(connection)

    suspend fun pages(connection: Connected) =
        machine.actions.pages(connection, store.session).takeIf { acceptsMenu(connection) }

    fun release() {
        read?.cancel()
        frame?.release()
        frame = null
        state = PageState.Offline
    }

    fun observe() {
        val connection = machine.connection
        val changed = source !== connection
        source = connection
        val item = store.snapshot.value.pages[id]
        val revised = item != null && item.rev > revision
        if (!changed && !revised) return
        if (revised) {
            revision = item.rev
            val content = item.content
            title = content.title
            if (content.removed && state !is PageState.Stopped) {
                release()
                state = PageState.Removed
                return
            }
        }
        if (state !is PageState.Stopped) reload()
    }

    fun reload() {
        release()
        val connection = machine.connection ?: return
        if (!current(connection)) return
        source = connection
        state = PageState.Loading
        read =
            machine.scope.launch {
                val result = machine.actions.page(connection, store.session, id)
                if (!isActive || !current(connection)) return@launch
                val next =
                    when (result) {
                        is Failure ->
                            when (result.code) {
                                ErrorCodes.UNKNOWN_METHOD -> PageState.Unsupported
                                ErrorCodes.PAGE_REMOVED -> PageState.Removed
                                else -> PageState.Failed(result.message)
                            }
                        is Success -> display(result.value)
                    }
                if (isActive && current(connection)) state = next
            }
    }

    private suspend fun display(result: PageRead): PageState {
        if (result.page.id != id) return PageState.Failed("The server returned a different page.")
        if (result.page.removed) return PageState.Removed
        title = result.page.title
        return withContext(machine.worker) {
            val html = result.html
            PageState.Ready(html.encodeToByteArray(), html.contains("<script", ignoreCase = true))
        }
    }

    fun detach(view: PageFrame) {
        if (frame === view) frame = null
        view.release()
    }

    fun attach(view: PageFrame, ready: PageState.Ready) {
        val connection = source ?: return
        if (state !== ready || !current(connection)) return
        frame?.release()
        frame = view
        view.load(
            ready.bytes,
            { current(connection) },
            { reason ->
                if (frame === view && current(connection)) {
                    frame = null
                    state = PageState.Stopped(reason)
                }
            },
        )
    }
}
