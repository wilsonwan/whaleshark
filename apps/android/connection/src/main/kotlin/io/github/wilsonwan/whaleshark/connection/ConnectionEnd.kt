package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * sshlib 0.6.16 can drop a request that arrives while it takes a connection down. It then never
 * answers that request.
 */
internal class ConnectionEnd {
    private val reached = Job()

    fun reach() {
        reached.complete()
    }

    /** Throws an [IOException] as soon as the connection ends, also when it ended before. */
    suspend fun <T> cuts(request: suspend () -> T): T = coroutineScope {
        val watch =
            launch(start = CoroutineStart.UNDISPATCHED) {
                reached.join()
                throw IOException("The connection ended")
            }
        request().also { watch.cancel() }
    }
}
