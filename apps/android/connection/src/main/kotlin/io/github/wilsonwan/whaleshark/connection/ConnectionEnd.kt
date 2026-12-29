package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select

/** An SSH request can be left without a reply when its transport closes. */
internal class ConnectionEnd {
    private val reached = Job()

    fun reach() {
        reached.complete()
    }

    /** Keeps a reply already received, or returns null when the connection ends without it. */
    suspend fun <T> await(reply: Deferred<T>): T? = select {
        reply.onAwait { it }
        reached.onJoin { null }
    }

    /** Throws an [IOException] as soon as the connection ends, also when it ended before. */
    suspend fun <T> cuts(request: suspend () -> T): T = coroutineScope {
        val watch =
            launch(start = CoroutineStart.UNDISPATCHED) {
                reached.join()
                throw IOException("The connection ended")
            }
        ensureActive()
        request().also { watch.cancel() }
    }
}
