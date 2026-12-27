package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job

fun interface SshClient {
    /**
     * Opens TCP to [address] and runs the key exchange. [trusts] is called inside the exchange,
     * before anything else is sent, and must answer at once. With [hostKeyType] only algorithms for
     * host keys of that type are offered. Cancelling closes everything this call started.
     */
    suspend fun connect(
        address: Address,
        hostKeyType: String?,
        trusts: (HostKey) -> Boolean,
    ): SshConnectResult
}

enum class UnreachableKind {
    Dns,
    Refused,
    /** The network knows no computer at that address. */
    NoRoute,
    Unreachable,
    TimeOut,
}

sealed interface SshConnectResult {
    class Connected(val connection: SshConnection) : SshConnectResult

    /**
     * `trusts` said no, or the key does not fit a [HostKey]. Nothing was sent after the key
     * exchange's reply.
     */
    data object HostKeyRefused : SshConnectResult

    data class Unreachable(val kind: UnreachableKind) : SshConnectResult

    data object NoHostKeyOfType : SshConnectResult

    data object NoCommonAlgorithm : SshConnectResult

    data object Failed : SshConnectResult
}

/** Each successive command uses a fresh channel on the signed-in connection. */
interface SshConnection {
    /**
     * Offers "none", then [SignInHandler.publicKey], keyboard-interactive and password, in that
     * order, and stops at the first the server accepts. An exception thrown by [handler] ends the
     * sign-in as [SignInResult.Failed] with it as the cause.
     */
    suspend fun signIn(user: String, handler: SignInHandler): SignInResult

    /** Null when the server refuses it. */
    suspend fun run(command: String): SshCommand?

    /** Unblocks pending I/O immediately. The owner must still call [close]. */
    fun abort()

    /** Ends the socket and every coroutine and thread this connection started. */
    suspend fun close()
}

internal suspend fun <T> SshConnection.abortOnCancellation(
    work: suspend CoroutineScope.() -> T
): T = coroutineScope {
    val breaker = Job(coroutineContext.job)
    breaker.invokeOnCompletion { cause ->
        if (cause == null) return@invokeOnCompletion
        try {
            abort()
        } catch (failure: IOException) {
            cause.addSuppressed(failure)
        }
    }
    val result = work()
    breaker.complete()
    result
}

interface SignInHandler {
    /** The SSH wire encoding of the key to offer, or null to offer none. */
    suspend fun publicKey(): ByteArray?

    /** The SSH signature blob over [data] made with the key from [publicKey]. */
    suspend fun sign(data: ByteArray): ByteArray

    /** One answer per prompt, or null to skip keyboard-interactive. */
    suspend fun answer(
        name: String,
        instruction: String,
        prompts: List<SignInPrompt>,
    ): List<String>?

    /** The password, or null to skip it. */
    suspend fun password(): String?

    suspend fun banner(text: String)
}

data class SignInPrompt(val text: String, val echo: Boolean)

sealed interface SignInResult {
    data object Success : SignInResult

    data object Rejected : SignInResult

    class Failed(val cause: Throwable?) : SignInResult
}

/** Closing its connection ends it. */
interface SshCommand {
    /** Standard output, in order. Closes when the command's output ends or the connection ends. */
    val stdout: ReceiveChannel<ByteArray>

    /** Standard error, like [stdout]. Must be read, or the server stops sending. */
    val stderr: ReceiveChannel<ByteArray>

    /** Suspends until the server's window takes [bytes]. Throws when the channel is gone. */
    suspend fun write(bytes: ByteArray)

    /** Ends input once, leaving both streams and the exit status readable. */
    suspend fun finishInput()

    /** Waits for the peer to close this channel. Throws if the connection ends first. */
    suspend fun awaitClose()

    /** Releases just this channel. Unread output can be lost. */
    fun release()

    /** Sends a request the server must answer. Returns when it did, or when the channel ended. */
    suspend fun probe()

    /** Waits for the exit status or the channel's end. Null when the channel ended without one. */
    suspend fun exitStatus(): Int?
}
