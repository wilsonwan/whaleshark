package io.github.wilsonwan.whaleshark.connection

import kotlinx.coroutines.channels.ReceiveChannel

/** Opens SSH connections. Only its implementation knows which SSH library is used. */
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
    Unreachable,
    TimeOut,
}

sealed interface SshConnectResult {
    class Connected(val connection: SshConnection) : SshConnectResult

    /** [SshClient.connect]'s `trusts` said no. Nothing was sent after the key exchange's reply. */
    data object HostKeyRefused : SshConnectResult

    data class Unreachable(val kind: UnreachableKind) : SshConnectResult

    /** The server has no host key of the type asked for. */
    data object NoHostKeyOfType : SshConnectResult

    data object NoCommonAlgorithm : SshConnectResult

    data object Failed : SshConnectResult
}

/** One connection, used for one command. */
interface SshConnection {
    /**
     * Offers "none", then [SignInHandler.publicKey], keyboard-interactive and password, in that
     * order, and stops at the first the server accepts. An exception thrown by [handler] ends the
     * sign-in as [SignInResult.Failed] with it as the cause.
     */
    suspend fun signIn(user: String, handler: SignInHandler): SignInResult

    /**
     * Runs [command] on a new session channel with no terminal, no shell, no environment and no
     * forwarding. Null when the server refuses it.
     */
    suspend fun run(command: String): SshCommand?

    /** Ends the socket and every coroutine and thread this connection started. */
    suspend fun close()
}

/** The callbacks of [SshConnection.signIn]. */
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

    /** The server accepted none of the methods offered. */
    data object Rejected : SignInResult

    class Failed(val cause: Throwable?) : SignInResult
}

/** A command started by [SshConnection.run]. Closing its connection ends it. */
interface SshCommand {
    /** Standard output, in order. Closes when the command's output ends or the connection ends. */
    val stdout: ReceiveChannel<ByteArray>

    /** Standard error, like [stdout]. Must be read, or the server stops sending. */
    val stderr: ReceiveChannel<ByteArray>

    /** Suspends until the server's window takes [bytes]. Throws when the channel is gone. */
    suspend fun write(bytes: ByteArray)

    /** Sends a request the server must answer. Returns when it did, or when the channel ended. */
    suspend fun probe()

    /** Waits for the exit status or the channel's end. Null when the channel ended without one. */
    suspend fun exitStatus(): Int?
}
