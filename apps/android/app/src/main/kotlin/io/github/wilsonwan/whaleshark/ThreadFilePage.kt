package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

private const val THREAD_FILE = "thread-file/"

/** One file of a [thread], in the folder of its [session]. */
internal data class ThreadFilePlace(val thread: String, val session: String, val path: String) {
    /** The page over the chat that shows it. */
    val route
        get() = THREAD_FILE + JsonArray(listOf(thread, session, path).map(::JsonPrimitive))

    companion object {
        fun of(route: String): ThreadFilePlace {
            val (thread, session, path) =
                Json.parseToJsonElement(route.removePrefix(THREAD_FILE)).jsonArray.map {
                    it.jsonPrimitive.content
                }
            return ThreadFilePlace(thread, session, path)
        }
    }
}

internal fun isThreadFile(route: String?) = route?.startsWith(THREAD_FILE) == true

/** What the server says of a file that is not there any more, or whose worktree is gone. */
internal val goneFiles = setOf("not_found", "worktree_missing", "worktree_removed")

/** The way from a file to the thread that made it. Null when the computer lists no such session. */
internal class ThreadOfFile(private val open: (() -> Unit)?) {
    fun action() = open?.let {
        HeaderAction(LineIcons.messageSquare, OPEN, "file-thread", onClick = it)
    }

    @Composable
    fun Gone() {
        SelectionContainer {
            Text("This file is not there any more.", Modifier.testTag("file-gone"))
        }
        if (open != null) Action(OPEN, "gone-thread", onClick = open)
    }

    private companion object {
        const val OPEN = "Open the thread"
    }
}

/** One file of a thread over the [chat] of its project. It leads nowhere else in the thread. */
@Composable
internal fun ThreadFileRoute(
    route: String,
    machine: Machine,
    chat: String,
    active: Boolean,
    openSession: (String) -> Unit,
    back: () -> Unit,
) {
    val sessions = machine.sessions ?: return
    val place = remember(route) { ThreadFilePlace.of(route) }
    val directory = machine.directory()
    val shown = remember { mutableStateOf<SessionFiles?>(null) }
    val before =
        (rememberLeftOff { shown.value?.let { FilesLeft(files = it.left).saved() } } as List<*>?)
            ?.let(FilesLeft::of)
    val files =
        retain(sessions, route, directory.cursor?.epoch) {
            SessionFiles(
                sessions,
                place.session,
                FilePlace(place.path).takeIf { before == null },
                before?.files ?: FolderPlace(),
                over = chat,
            )
        }
    SideEffect { shown.value = files }
    val connection = sessions.link.state.collectAsState().value as? Connected
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(files, active, lifecycle, connection) {
        fun observe() =
            files.observe(
                active && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED),
                connection,
            )
        val observer = LifecycleEventObserver { _, _ -> observe() }
        lifecycle.addObserver(observer)
        observe()
        onDispose {
            lifecycle.removeObserver(observer)
            files.observe(false, connection)
        }
    }
    val mission = directory.missionOf(chat)?.mission
    val thread = mission?.let { directory.threadOf(it, place.thread) }
    val session =
        listOfNotNull(thread?.session, place.session).find { directory.session(it) != null }
    FilesScreen(
        files,
        thread?.title.orEmpty(),
        thread = ThreadOfFile(session?.let { { openSession(it) } }),
        close = back,
    )
}
