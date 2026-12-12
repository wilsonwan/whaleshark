package io.github.wilsonwan.whaleshark.connection

import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Forwards loopback connections to [target] until paused; paused, it forwards nothing either way.
 */
class LoopbackRelay(@Volatile var target: Address) : Closeable {
    private val server = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    private val sockets = CopyOnWriteArrayList<Socket>()
    private val lock = ReentrantLock()
    private val resumed = lock.newCondition()
    private var paused = false

    val address: Address
        get() = Address("127.0.0.1", server.localPort)

    init {
        start("test-relay-accept") {
            while (true) {
                val client = server.accept()
                val upstream = Socket(InetAddress.getLoopbackAddress(), target.port)
                sockets += listOf(client, upstream)
                start("test-relay-up") { pump(client, upstream) }
                start("test-relay-down") { pump(upstream, client) }
            }
        }
    }

    fun pause() {
        lock.withLock { paused = true }
    }

    fun resume() {
        lock.withLock {
            paused = false
            resumed.signalAll()
        }
    }

    override fun close() {
        resume()
        server.close()
        sockets.forEach { it.close() }
    }

    private fun pump(from: Socket, to: Socket) {
        val buffer = ByteArray(16 * 1024)
        from.use {
            to.use {
                while (true) {
                    val read = from.getInputStream().read(buffer)
                    if (read < 0) return
                    lock.withLock { while (paused) resumed.await() }
                    to.getOutputStream().write(buffer, 0, read)
                }
            }
        }
    }

    private fun start(name: String, body: () -> Unit) {
        Thread(
                {
                    try {
                        body()
                    } catch (_: IOException) {
                        return@Thread
                    }
                },
                name,
            )
            .apply { isDaemon = true }
            .start()
    }
}
