package io.github.wilsonwan.whaleshark

import android.util.AtomicFile
import io.github.wilsonwan.whaleshark.watch.HOUR
import java.io.*
import kotlinx.serialization.json.Json

private const val SESSION_BYTES = 8 * 1024 * 1024

internal typealias WatchSessions = Map<String, Map<String, String?>>

internal data class Refusal(val time: Long, val sequence: Long) : Serializable

internal data class WatchFlags(
    val asked: Boolean = false,
    val refused: Long = 0,
    val warned: Long? = null,
    val sequence: Long = 0,
) {
    val nextSequence
        get() = if (sequence == Long.MAX_VALUE) 1L else sequence + 1

    fun canWarn(now: Long) = warned == null || now - warned >= HOUR
}

internal data class SetupFlags(
    val samsung: Boolean = false,
    val hidden: Boolean = false,
    val acknowledged: Long = 0,
    val acknowledgedSequence: Long = 0,
    /** Whether a notification shows what is asked and how a turn ended. */
    val asks: Boolean = true,
)

/** Earlier versions open the notifications page unasked while this is false in the file. */
private const val EARLIER_SETUP_SHOWN = true

internal class WatchFiles(folder: File, private val boot: Int) {
    private val setup = AtomicFile(File(folder, "notification-setup"))

    fun setup() =
        synchronized(setupGuard) {
            read(setup, 32, SetupFlags()) {
                val version = readUnsignedByte()
                require(version in 1..3)
                fun flag() = readUnsignedByte().also { require(it <= 1) } == 1
                flag()
                SetupFlags(
                    flag(),
                    flag(),
                    readLong().also { require(it >= 0) },
                    if (version == 1) 0 else readLong().also { require(it >= 0) },
                    version < 3 || flag(),
                )
            }
        }

    fun save(flags: SetupFlags) =
        synchronized(setupGuard) {
            write(setup, 32) {
                writeByte(3)
                writeBoolean(EARLIER_SETUP_SHOWN)
                writeBoolean(flags.samsung)
                writeBoolean(flags.hidden)
                writeLong(flags.acknowledged)
                writeLong(flags.acknowledgedSequence)
                writeBoolean(flags.asks)
            }
        }

    private companion object {
        val setupGuard = Any()
    }

    private val sessions = AtomicFile(File(folder, "watch-sessions"))
    private val links = AtomicFile(File(folder, "watch-links"))
    private val settings = AtomicFile(File(folder, "watch-settings"))

    private fun <T> read(
        file: AtomicFile,
        limit: Int,
        default: T,
        decode: DataInputStream.() -> T,
    ): T =
        try {
            val bytes = file.openRead().use { it.readNBytes(limit + 1) }
            require(bytes.size <= limit)
            val input = DataInputStream(bytes.inputStream())
            val data = input.decode()
            require(input.read() == -1)
            data
        } catch (_: Exception) {
            file.delete()
            default
        }

    private fun write(file: AtomicFile, limit: Int, encode: DataOutputStream.() -> Unit): Boolean {
        val buffer = ByteArrayOutputStream()
        DataOutputStream(buffer).use(encode)
        require(buffer.size() <= limit)
        try {
            val output = file.startWrite()
            try {
                buffer.writeTo(output)
                file.finishWrite(output)
                return true
            } catch (e: IOException) {
                file.failWrite(output)
                throw e
            }
        } catch (_: IOException) {
            if (file !== setup) file.delete()
            return false
        }
    }

    fun restore(now: Long): Map<String, Long?> =
        read(links, 32768, emptyMap()) {
            val count = readInt()
            require(count in 1..32)
            buildMap {
                repeat(count) {
                    val length = readInt()
                    require(length in 1..128)
                    val id = String(CharArray(length) { readChar() })
                    require(id !in this)
                    val since = readLong()
                    require(since in -1..now)
                    put(id, since.takeIf { it >= 0 })
                }
            }
        }

    fun sessions(): WatchSessions =
        read(sessions, SESSION_BYTES, emptyMap()) {
            Json.decodeFromString<WatchSessions>(readBytes().decodeToString())
        }

    fun save(records: Map<String, Long?>, watched: WatchSessions = emptyMap()) {
        if (watched.isEmpty()) sessions.delete()
        else {
            val bytes = Json.encodeToString(watched).encodeToByteArray()
            if (bytes.size <= SESSION_BYTES) write(sessions, SESSION_BYTES) { write(bytes) }
            else sessions.delete()
        }
        if (records.isEmpty()) return links.delete()
        write(links, 32768) {
            require(records.size <= 32)
            writeInt(records.size)
            for ((id, since) in records) {
                require(id.length in 1..128 && (since == null || since >= 0))
                writeInt(id.length)
                writeChars(id)
                writeLong(since ?: -1)
            }
        }
    }

    fun flags(now: Long) =
        read(settings, 64, WatchFlags()) {
            val header = readUnsignedByte()
            require(header in 0..3)
            val asked = header and 1
            val refused = readLong()
            val warned = readLong()
            val previousBoot = readInt()
            require(refused >= 0 && warned >= -1 && previousBoot >= 0)
            require(previousBoot != boot || warned <= now)
            WatchFlags(
                asked == 1,
                refused,
                warned.takeIf { it >= 0 && previousBoot == boot },
                if (header < 2) 0 else readLong().also { require(it >= 0) },
            )
        }

    fun save(flags: WatchFlags) =
        write(settings, 64) {
            writeByte(if (flags.asked) 3 else 2)
            writeLong(flags.refused)
            writeLong(flags.warned ?: -1)
            writeInt(boot)
            writeLong(flags.sequence)
        }
}
