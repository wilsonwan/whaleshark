package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.ConcurrentLinkedQueue

/**
 * An SSH connection that the person answered for. It is kept while the computer has no server that
 * answers, so that installing one and connecting to it do not ask for the same password again.
 */
internal class KeptSignIn(
    private val connection: SshConnection,
    val address: Address,
    val key: HostKey,
) {
    @Volatile
    var isUsable = true
        private set

    @Volatile private var isAttached = false
    @Volatile private var isAttachOver = false

    /** Closing it leaves the connection to the next step. */
    fun forSetup(): SshConnection = Lent { !isUsable }

    /** Closing it leaves the connection to the next step until [attached]. */
    fun forAttach(): SshConnection {
        isAttachOver = false
        return Lent {
            isAttachOver = true
            !isUsable || isAttached
        }
    }

    /** The connection now lives and ends with the server's own, which may be over already. */
    suspend fun attached() {
        isAttached = true
        if (isAttachOver) connection.close()
    }

    suspend fun end() {
        isUsable = false
        connection.close()
    }

    private inner class Lent(private val ends: () -> Boolean) : SshConnection by connection {
        private val commands = ConcurrentLinkedQueue<SshCommand>()

        override suspend fun run(command: String) = connection.run(command)?.also(commands::add)

        override fun abort() {
            isUsable = false
            connection.abort()
        }

        override suspend fun close() {
            if (ends()) connection.close() else for (command in commands) command.release()
        }
    }
}
