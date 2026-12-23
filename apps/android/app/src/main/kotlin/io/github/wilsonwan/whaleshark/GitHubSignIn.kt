package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal sealed interface SignInStep {
    data object Choosing : SignInStep

    data object Starting : SignInStep

    data class Changed(val change: SignInChange) : SignInStep

    data object Lost : SignInStep
}

private fun goesOn(change: SignInChange) =
    change is SignInChange.GettingTool || change is SignInChange.Waiting

/** The sign-in to GitHub on one computer, and the account that is signed in there. */
internal class GitHubSignIn(private val machine: MachineSessions) {
    private class Attempt {
        var run: String? = null
        var left = false
    }

    private var attempt: Attempt? = null

    /** Null while the sign-in is not open. */
    var step by mutableStateOf<SignInStep?>(null)
        private set

    var git by mutableStateOf(true)
    var confirming by mutableStateOf(false)

    /** How many sign-ins succeeded. What was read before one of them is out of date. */
    var succeeded by mutableIntStateOf(0)
        private set

    /** Null while it is read. */
    var account by mutableStateOf<SessionResult<ForgeAccount>?>(null)
        private set

    private var reading = 0

    /** Keeps the connection open while the app is hidden, until what it gives is called. */
    var keepOpen: () -> (() -> Unit) = { {} }

    val offered
        get() = machine.connection?.let { GITHUB_SIGN_IN in it.features } == true

    val waiting
        get() = (step as? SignInStep.Changed)?.change as? SignInChange.Waiting

    val running
        get() =
            step == SignInStep.Starting ||
                (step as? SignInStep.Changed)?.change?.let(::goesOn) == true

    /** What to do once this sign-in succeeded. */
    private var then: (() -> Unit)? = null

    fun open(then: (() -> Unit)? = null) {
        if (step != null) return
        this.then = then
        git = true
        step = SignInStep.Choosing
    }

    fun start() {
        if (step == null || running) return
        val source = machine.connection
        if (source == null) {
            step = SignInStep.Lost
            return
        }
        val own = Attempt()
        attempt = own
        step = SignInStep.Starting
        val withGit = git
        machine.scope.launch {
            val release = keepOpen()
            try {
                follow(own, source, withGit)
            } finally {
                release()
            }
        }
    }

    private fun show(own: Attempt, next: SignInStep) {
        if (attempt !== own || own.left) return
        step = next
        if (running) return
        attempt = null
        confirming = false
    }

    private suspend fun follow(own: Attempt, source: Connected, withGit: Boolean) = coroutineScope {
        val events = Channel<SignInEvent>(Channel.UNLIMITED)
        val listening =
            launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect {
                    if (it.name == SIGN_IN_CHANGED) events.send(readSignInEvent(it.data))
                }
            }
        val connected =
            launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.state.first { it !== source }
                events.close()
            }
        when (val reply = machine.actions.forge(source, signInToGitHub(withGit)) { true }) {
            is SessionResult.Failure ->
                show(
                    own,
                    if (machine.connection !== source) SignInStep.Lost
                    else SignInStep.Changed(SignInChange.Failed(reply.message)),
                )
            is SessionResult.Success -> {
                own.run = reply.value
                if (own.left) stop(source, reply.value)
                var ended = false
                for (event in events) {
                    if (event.run != reply.value) continue
                    val change = event.change
                    ended = !goesOn(change)
                    show(own, SignInStep.Changed(change))
                    if (change is SignInChange.SignedIn) renew(change.login)
                    if (ended) break
                }
                if (!ended) show(own, SignInStep.Lost)
            }
        }
        listening.cancel()
        connected.cancel()
    }

    private suspend fun stop(source: Connected, run: String) {
        machine.actions.forge(source, stopGitHubSignIn(run)) { true }
    }

    private fun renew(login: String) {
        reading++
        account = SessionResult.Success(ForgeAccount("signed-in", login))
        succeeded++
        machine.forge.store?.refresh()
        then?.invoke()
        then = null
    }

    /** Asks before it stops a code that waits. */
    fun back() {
        if (waiting != null) confirming = true else leave()
    }

    /** Closes the sign-in and stops it on the computer, unless it is over. */
    fun leave() {
        step = null
        confirming = false
        then = null
        val own = attempt ?: return
        attempt = null
        own.left = true
        val run = own.run ?: return
        val source = machine.connection ?: return
        machine.scope.launch { stop(source, run) }
    }

    fun readAccount() {
        val source = machine.connection ?: return
        val own = ++reading
        account = null
        machine.scope.launch {
            val result = machine.actions.forge(source, forgeAccount(true)) { own == reading }
            if (own == reading) account = result
        }
    }
}
