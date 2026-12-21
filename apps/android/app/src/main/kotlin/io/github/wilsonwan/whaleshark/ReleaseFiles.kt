package io.github.wilsonwan.whaleshark

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val DOWNLOADS = "$RELEASES/download/v"
private const val SUMS = "SHA256SUMS"
internal const val SUMS_LIMIT = 4096
internal const val APK_LIMIT = 200L * 1024 * 1024
private const val MOST_HOPS = 6
internal const val LIST_TIME = 120_000L
private const val APK_TIME = 1_800_000L
private const val CHUNK = 64 * 1024

private val redirects = setOf(301, 302, 303, 307, 308)
private val storage = Regex("""https://release-assets\.githubusercontent\.com(?::443)?/[!-~]*""")
private val listed = Regex("([a-f0-9]{64}) {2}([a-zA-Z0-9_][a-zA-Z0-9._-]{0,127})")

internal fun apkName(version: String) = "whaleshark-android-$version.apk"

/**
 * The digests in a release's `SHA256SUMS`, by file name, whatever files the release holds. Gives
 * null when any line is malformed or names a file twice. Check the signature over [bytes] first.
 */
internal fun readSignedList(bytes: ByteArray): Map<String, String>? {
    if (bytes.size > SUMS_LIMIT) return null
    val lines = String(bytes, Charsets.ISO_8859_1).split('\n')
    if (lines.last().isNotEmpty()) return null
    val digests = mutableMapOf<String, String>()
    for (line in lines.dropLast(1)) {
        val (digest, name) = listed.matchEntire(line)?.destructured ?: return null
        if (digests.put(name, digest) != null) return null
    }
    return digests
}

/** GitHub has no such file. */
internal class Missing : Unreadable()

/** The answer is larger than the limit. */
internal class Oversized : Unreadable()

internal class Unsigned : IOException("The release is not signed by the project's key.")

/** Where a download goes. Both calls come from a background thread. */
internal interface Download {
    /** Comes once, before the first bytes, with the size when the server gave it. */
    fun begin(total: Long?)

    fun receive(bytes: ByteArray, count: Int)
}

/** Reads the files of one published release from GitHub and the one host it stores them on. */
internal class ReleaseFiles(
    running: String,
    private val key: ReleaseKey,
    open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    private val web = ReleaseWeb(running, open)

    /** The SHA-256 that the signed list of [version] gives for its APK. */
    suspend fun digest(version: String): String =
        within(LIST_TIME) {
            val sums = web.small(address(version, SUMS), SUMS_LIMIT)
            val signature =
                try {
                    web.small(address(version, "$SUMS.sig"), SIGNATURE_LIMIT)
                } catch (_: Missing) {
                    throw Unsigned()
                }
            if (!key.signs(sums, signature.decodeToString())) throw Unsigned()
            readSignedList(sums)?.get(apkName(version)) ?: throw Unreadable()
        }

    /** Reads the APK of [version]. Throws when it is cut off or over the limit. */
    suspend fun apk(version: String, download: Download) =
        within(APK_TIME) { web.file(address(version, apkName(version)), APK_LIMIT, download) }

    private fun address(version: String, name: String) = "$DOWNLOADS$version/$name"
}

internal suspend fun <T : Any> within(limit: Long, read: suspend () -> T): T =
    withTimeoutOrNull(limit) { read() } ?: throw SocketTimeoutException()

/** Reads files that GitHub publishes, from GitHub and the one host it stores them on. */
internal class ReleaseWeb(
    private val running: String,
    private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    /** Reads [url] into memory, at most [limit] bytes. */
    suspend fun small(url: String, limit: Int): ByteArray {
        val read = ByteArrayOutputStream()
        val memory =
            object : Download {
                override fun begin(total: Long?) = Unit

                override fun receive(bytes: ByteArray, count: Int) = read.write(bytes, 0, count)
            }
        file(url, limit.toLong(), memory)
        return read.toByteArray()
    }

    suspend fun file(url: String, limit: Long, download: Download) {
        val visited = mutableSetOf<String>()
        var next: String? = url
        while (next != null) {
            if (visited.size == MOST_HOPS || !visited.add(next)) throw Unreadable()
            next = hop(next, limit, download)
        }
    }

    /** Reads [url] into [download], or gives the address it redirects to. */
    private suspend fun hop(url: String, limit: Long, download: Download): String? =
        coroutineScope {
            val connection = open(URL(url))
            val closer =
                launch(Dispatchers.IO, CoroutineStart.UNDISPATCHED) {
                    try {
                        awaitCancellation()
                    } finally {
                        connection.disconnect()
                    }
                }
            try {
                withContext(Dispatchers.IO) {
                    connection.ask()
                    when (connection.responseCode) {
                        in redirects -> connection.next()
                        404 -> throw Missing()
                        200 -> {
                            read(connection, limit, download)
                            null
                        }
                        else -> throw Unreadable()
                    }
                }
            } catch (failure: IOException) {
                ensureActive()
                throw failure
            } finally {
                closer.cancel()
            }
        }

    private fun HttpURLConnection.ask() {
        instanceFollowRedirects = false
        connectTimeout = 30_000
        readTimeout = 60_000
        useCaches = false
        setRequestProperty("User-Agent", "Whaleshark/$running")
        setRequestProperty("Connection", "close")
        // Without this, Android asks for gzip and hides the length of what it unpacks.
        setRequestProperty("Accept-Encoding", "identity")
    }

    private fun HttpURLConnection.header(name: String) =
        headerFields.entries.filter { name.equals(it.key, ignoreCase = true) }.flatMap { it.value }

    private fun HttpURLConnection.next(): String {
        val target = header("Location").singleOrNull() ?: throw Unreadable()
        if (target.length > 8192 || !storage.matches(target)) throw Unreadable()
        if ('#' in target || '\\' in target) throw Unreadable()
        return target
    }

    private fun HttpURLConnection.length(limit: Long): Long? {
        val lengths = header("Content-Length")
        val transfer = header("Transfer-Encoding")
        val encoding = header("Content-Encoding")
        if (header("Content-Range").isNotEmpty()) throw Unreadable()
        if (encoding.isNotEmpty() && encoding.singleOrNull()?.lowercase() != "identity")
            throw Unreadable()
        if (transfer.isNotEmpty()) {
            if (transfer.singleOrNull()?.lowercase() != "chunked" || lengths.isNotEmpty())
                throw Unreadable()
        }
        if (lengths.isEmpty()) return null
        val length = lengths.singleOrNull()?.takeIf { it.all { digit -> digit in '0'..'9' } }
        val bytes = length?.toLongOrNull()?.takeIf { it > 0 } ?: throw Unreadable()
        return bytes.takeIf { it <= limit } ?: throw Oversized()
    }

    private fun CoroutineScope.read(
        connection: HttpURLConnection,
        limit: Long,
        download: Download,
    ) {
        val total = connection.length(limit)
        var received = 0L
        val chunk = ByteArray(CHUNK)
        connection.inputStream.use { input ->
            while (true) {
                ensureActive()
                val count = input.read(chunk)
                if (count < 0) break
                if (received == 0L) download.begin(total)
                received += count
                if (received > limit) throw Oversized()
                if (total != null && received > total) throw Unreadable()
                download.receive(chunk, count)
            }
        }
        if (received == 0L || (total != null && received != total)) throw EOFException()
    }
}

/**
 * Whether GitHub answers that the file at [url] is no longer published. Any other answer, or none
 * within the time of the update check, counts as not gone.
 */
internal class ReleaseArchives(
    private val running: String,
    private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    suspend fun gone(url: String): Boolean {
        if (!url.startsWith("$RELEASES/download/")) return false
        return withTimeoutOrNull(GONE_TIME) {
            withContext(Dispatchers.IO) {
                try {
                    val connection = open(URL(url))
                    connection.instanceFollowRedirects = false
                    connection.requestMethod = "HEAD"
                    connection.connectTimeout = GONE_TIME.toInt()
                    connection.readTimeout = GONE_TIME.toInt()
                    connection.useCaches = false
                    connection.setRequestProperty("User-Agent", "Whaleshark/$running")
                    try {
                        connection.responseCode == 404
                    } finally {
                        connection.disconnect()
                    }
                } catch (_: IOException) {
                    false
                }
            }
        } == true
    }

    private companion object {
        const val GONE_TIME = 30_000L
    }
}
