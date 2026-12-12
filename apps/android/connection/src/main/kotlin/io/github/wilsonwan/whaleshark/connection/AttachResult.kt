package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay

const val MAX_SIGN_IN_QUESTIONS = 8
const val MAX_NOTICES = 8
const val MAX_STDERR_BYTES = 16 * 1024
const val MAX_UNSENT_BYTES = 32L * 1024 * 1024

/** What stops every retry until the person acts. */
sealed interface NeedsPersonReason {
    data class HostKeyUnknown(val address: Address) : NeedsPersonReason

    /** [stored] and [offered] are `SHA256:` fingerprints. */
    data class HostKeyChanged(val address: Address, val stored: String, val offered: String) :
        NeedsPersonReason

    data object SignInNeeded : NeedsPersonReason

    data object AuthRejected : NeedsPersonReason

    data object KeyUnreadable : NeedsPersonReason
}

enum class NotInstalledReason {
    Missing,
    /** The server there has no `attach` command. */
    Old,
}

/** How one attempt to one address ended. */
sealed interface AttachResult {
    /**
     * The server answered `ok`. The carrier owns the SSH connection from here. [timeLeft] is what
     * the status line left of [AttachLimits.statusLine].
     */
    class Attached(val carrier: AttachCarrier, val timeLeft: Duration) : AttachResult

    /** The attempt's SSH connection is closed. */
    sealed interface Failure : AttachResult

    data class NeedsPerson(val reason: NeedsPersonReason) : Failure

    data class NotInstalled(val reason: NotInstalledReason) : Failure

    data object NotRunning : Failure

    /** The address could not be reached. [message] names it. */
    data class Unreachable(val address: Address, val kind: UnreachableKind) : Failure {
        val message: String =
            cutMessage(
                when (kind) {
                    UnreachableKind.Dns -> "${address.host} could not be found."
                    UnreachableKind.Refused -> "$address refused the connection."
                    UnreachableKind.Unreachable -> "$address cannot be reached."
                    UnreachableKind.TimeOut -> "$address did not answer in time."
                }
            )
    }

    /** [message] is at most [MAX_MESSAGE_LENGTH] characters. */
    data class Failed(val message: String) : Failure {
        init {
            require(message.length <= MAX_MESSAGE_LENGTH) { "A message is too long" }
        }
    }
}

/**
 * Sends a probe every [interval]. A probe still unanswered when the next one is due is a miss, and
 * [misses] misses in a row end the connection.
 */
open class KeepAlive(val interval: Duration = 15.seconds, val misses: Int = 3) {
    /** Returns when the next probe is due. */
    open suspend fun awaitNext() = delay(interval)
}

data class AttachLimits(
    /** For TCP and the key exchange together. */
    val connect: Duration = 15.seconds,
    val hostKeyAnswer: Duration = 2.minutes,
    val backgroundSignIn: Duration = 30.seconds,
    /**
     * Restarted when the person sees a notice and when they answer. Time spent asking does not
     * count.
     */
    val personSignIn: Duration = 2.minutes,
    val signInAnswer: Duration = 2.minutes,
    /**
     * From asking for the command to the end of its status line. The start of the protocol after it
     * gets what is left.
     */
    val statusLine: Duration = 30.seconds,
    val keepAlive: KeepAlive = KeepAlive(),
    val unsentBytes: Long = MAX_UNSENT_BYTES,
)

internal fun AttachLimits.unansweredMessage(name: String) =
    cutMessage("$name did not answer within ${statusLine.inWholeSeconds} seconds.")
