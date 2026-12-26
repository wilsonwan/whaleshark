package io.github.wilsonwan.whaleshark

import android.content.Context
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.connection.VerifiedAttach
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.MachineSetup
import io.github.wilsonwan.whaleshark.setup.Outcome
import io.github.wilsonwan.whaleshark.setup.Progress
import io.github.wilsonwan.whaleshark.setup.SetupState
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The connections whose computer is to get a server by itself: since the person added them or asked
 * for the install, until they connected once or the person cancelled it.
 */
internal class AddedConnections(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("added", scope, context, io)
    private val held = MutableStateFlow(emptySet<String>())
    val ids = held.asStateFlow()

    suspend fun load() {
        val saved = store.read { it.getStringSet(IDS, null).orEmpty().toSet() }.orEmpty()
        held.update { it + saved }
    }

    fun holds(id: String) = id in held.value

    fun add(id: String) {
        if (holds(id)) return
        val all = held.updateAndGet { it + id }
        store.save { putStringSet(IDS, all) }
    }

    /** Returns once the change is on the phone's storage. */
    suspend fun remove(id: String) {
        if (!holds(id)) return
        val all = held.updateAndGet { it - id }
        store.write { putStringSet(IDS, all) }
    }

    private companion object {
        const val IDS = "ids"
    }
}

private sealed interface Next {
    /** The person cancelled it, or removed the connection. */
    data object Dropped : Next

    data object Connected : Next

    data class Install(val offer: SetupState.Ready, val attach: VerifiedAttach) : Next
}

private fun next(attach: VerifiedAttach?, setup: SetupState, progress: Progress): Next? {
    val state = attach?.state
    if (state is MachineState.Connected) return Next.Connected
    if ((state as? MachineState.NotInstalled)?.reason != NotInstalledReason.Missing) return null
    if (
        setup !is SetupState.Ready ||
            !setup.canInstall ||
            setup.replaces ||
            setup.facts.current != null
    )
        return null
    if (progress.action != null && progress.result == null) return null
    return Next.Install(setup, attach)
}

/** The connection went away, so that the computer itself did not make the install fail. */
private val Outcome.Failure.isCutOff
    get() = reason == null && (step?.exit == null || step?.unknown == true)

/** How long an install that failed waits at first. Each time after that it waits twice as long. */
internal class InstallPauses(
    val cutOff: Duration = 10.seconds,
    val failed: Duration = 5.minutes,
    val longest: Duration = 60.minutes,
)

/**
 * Installs the server on the computer of a connection for as long as [added] holds it and it has
 * none: again after each time that the app reaches it, and less often once the computer itself
 * makes it fail. It never replaces a server that is set up there. Runs until it is cancelled.
 */
internal suspend fun installAdded(
    id: String,
    connection: MachineConnection,
    setup: MachineSetup,
    added: AddedConnections,
    pauses: InstallPauses = InstallPauses(),
) {
    var refused: SetupState.Ready? = null
    var tried: VerifiedAttach? = null
    var counted: Outcome? = null
    var times = 0
    while (true) {
        added.ids.first { id in it }
        val next =
            combine(added.ids, connection.attaches, setup.setupState, setup.progress) {
                    ids,
                    attach,
                    state,
                    progress ->
                    if (id !in ids) Next.Dropped else next(attach, state, progress)
                }
                .first {
                    it != null &&
                        (it !is Next.Install || it.offer !== refused && it.attach !== tried)
                }
        if (next is Next.Connected) added.remove(id)
        if (next !is Next.Install) {
            tried = null
            times = 0
            continue
        }
        val pressed = setup.progress.value.takeIf { it.action == Operation.INSTALL }?.result
        val result =
            if (pressed is Outcome.Failure && pressed !== counted) pressed
            else setup.install(next.offer)
        counted = result
        if (setup.progress.value.action != Operation.INSTALL) {
            refused = next.offer
            continue
        }
        tried = next.attach
        if (result !is Outcome.Failure) continue
        val first = if (result.isCutOff) pauses.cutOff else pauses.failed
        val pause = minOf(first * (1 shl minOf(times++, 10)), pauses.longest)
        withTimeoutOrNull(pause) { added.ids.first { id !in it } }
        if (result.isCutOff) connection.retryAfterChange(next.attach)
    }
}
