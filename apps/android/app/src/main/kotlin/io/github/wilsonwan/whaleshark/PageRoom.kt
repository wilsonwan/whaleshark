package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PageProxy
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/** What the app's WebViews share, and one page needs for itself. */
internal interface WebViewGround {
    /** Sends everything that a WebView asks for to [port] of this phone. */
    suspend fun route(port: Int)

    suspend fun unroute()

    /** Deletes what pages stored. */
    suspend fun empty()
}

/**
 * The proxy, the route and the empty storage of one page. The file [mark] exists while something
 * may be stored.
 */
internal class PageRoom
private constructor(
    val proxy: PageProxy,
    private val ground: WebViewGround,
    private val mark: File,
) {
    /** Leaves nothing behind. It runs to its end also when the caller is cancelled. */
    suspend fun leave() =
        withContext(NonCancellable) {
            proxy.stop()
            try {
                ground.empty()
                withContext(Dispatchers.IO) { mark.delete() }
            } finally {
                try {
                    ground.unroute()
                } finally {
                    proxy.close()
                }
            }
        }

    companion object {
        /**
         * Gives what [use] makes in the room, or leaves the room when that fails or is cancelled.
         */
        suspend fun <T> enter(
            ground: WebViewGround,
            mark: () -> File,
            proxy: () -> PageProxy,
            use: (PageRoom) -> T,
        ): T {
            var room: PageRoom? = null
            var used = false
            try {
                withContext(Dispatchers.IO) {
                    val file = mark()
                    file.createNewFile()
                    room = PageRoom(proxy(), ground, file)
                }
                val entered = checkNotNull(room)
                ground.route(entered.proxy.port)
                ground.empty()
                return use(entered).also { used = true }
            } finally {
                if (!used) room?.leave()
            }
        }
    }
}
