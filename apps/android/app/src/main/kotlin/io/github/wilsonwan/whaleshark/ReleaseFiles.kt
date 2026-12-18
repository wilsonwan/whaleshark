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
private const val LIST_TIME = 120_000L
private const val APK_TIME = 1_800_000L
private const val CHUNK = 64 * 1024

private val redirects = setOf(301, 302, 303, 307, 308)
private val storage = Regex("""https://release-assets\.githubusercontent\.com(?::443)?/[!-~]*""")
private val digest = Regex("[a-f0-9]{64}")
private val firstLine = Regex("[a-f0-9]{64}  Whaleshark-([0-9.]{5,11})-x86_64\\.AppImage")

internal fun apkName(version: String) = "whaleshark-android-$version.apk"

private fun payload(version: String) =
    listOf(
        "Whaleshark-$version-x86_64.AppImage",
        "Whaleshark-Setup-$version-x64.exe",
        "server-release.json",
        apkName(version),
        apkName(version) + ".sha256",
        "whaleshark-server-$version-linux-arm64.tar.gz",
        "whaleshark-server-$version-linux-x64.tar.gz",
    )

/** What `SHA256SUMS` says: the release's version and the lowercase SHA-256 of its APK. */
internal data class SignedList(val version: String, val apk: String)

/** Reads the exact file that the release workflow writes, or gives null for any other. */
internal fun readSums(bytes: ByteArray): SignedList? {
    if (bytes.size > SUMS_LIMIT) return null
    val lines = String(bytes, Charsets.ISO_8859_1).split('\n')
    val version = firstLine.matchEntire(lines.first())?.groupValues?.get(1)
    if (version == null || !release(version)) return null
    val names = payload(version)
    if (lines.last().isNotEmpty() || lines.size != names.size + 1) return null
    val digests =
        names.zip(lines) { name, line ->
            line.take(64).takeIf { digest.matches(it) && line == "$it  $name" } ?: return null
        }
    return SignedList(version, digests[names.indexOf(apkName(version))])
}

private class Missing : Unreadable()

internal class Unsigned : IOException("The release is not signed by the project's key.")

/** Where a download goes. Both calls come from a background thread. */
internal interface Download {
    /** Comes once, before the first bytes, with the size when the server gave it. */
    fun begin(total: Long?)

    fun receive(bytes: ByteArray, count: Int)
}

/** Reads the files of one published release from GitHub and the one host it stores them on. */
internal class ReleaseFiles(
    private val running: String,
    private val key: ReleaseKey,
    private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    /** The SHA-256 that the signed list of [version] gives for its APK. */
    suspend fun digest(version: String): String =
        within(LIST_TIME) {
            val sums = small(version, SUMS, SUMS_LIMIT)
            val signature =
                try {
                    small(version, "$SUMS.sig", SIGNATURE_LIMIT)
                } catch (_: Missing) {
                    throw Unsigned()
                }
            if (!key.signs(sums, signature.decodeToString())) throw Unsigned()
            readSums(sums)?.takeIf { it.version == version }?.apk ?: throw Unreadable()
        }

    /** Reads the APK of [version]. Throws when it is cut off or over the limit. */
    suspend fun apk(version: String, download: Download) =
        within(APK_TIME) { file(version, apkName(version), APK_LIMIT, download) }

    private suspend fun <T : Any> within(limit: Long, read: suspend () -> T): T =
        withTimeoutOrNull(limit) { read() } ?: throw SocketTimeoutException()

    private suspend fun small(version: String, name: String, limit: Int): ByteArray {
        val read = ByteArrayOutputStream()
        val memory =
            object : Download {
                override fun begin(total: Long?) = Unit

                override fun receive(bytes: ByteArray, count: Int) = read.write(bytes, 0, count)
            }
        file(version, name, limit.toLong(), memory)
        return read.toByteArray()
    }

    private suspend fun file(version: String, name: String, limit: Long, download: Download) {
        val visited = mutableSetOf<String>()
        var url: String? = "$DOWNLOADS$version/$name"
        while (url != null) {
            if (visited.size == MOST_HOPS || !visited.add(url)) throw Unreadable()
            url = hop(url, limit, download)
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
        return length?.toLongOrNull()?.takeIf { it in 1..limit } ?: throw Unreadable()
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
                if (received > (total ?: limit)) throw Unreadable()
                download.receive(chunk, count)
            }
        }
        if (received == 0L || (total != null && received != total)) throw EOFException()
    }
}
