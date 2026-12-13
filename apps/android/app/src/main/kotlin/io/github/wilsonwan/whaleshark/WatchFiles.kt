package io.github.wilsonwan.whaleshark

import android.util.AtomicFile
import io.github.wilsonwan.whaleshark.watch.HOUR
import java.io.*

internal data class WatchFlags(
    val asked: Boolean = false,
    val refused: Long = 0,
    val warned: Long? = null,
) {
    fun canWarn(now: Long) = warned == null || now - warned >= HOUR
}

internal data class SetupFlags(
    val shown: Boolean = false,
    val samsung: Boolean = false,
    val hidden: Boolean = false,
    val acknowledged: Long = 0,
)

internal class WatchFiles(folder: File, private val boot: Int) {
    private val setup = AtomicFile(File(folder, "notification-setup"))

    fun setup() =
        read(setup, 32, SetupFlags()) {
            require(readUnsignedByte() == 1)
            fun flag() = readUnsignedByte().also { require(it <= 1) } == 1
            SetupFlags(flag(), flag(), flag(), readLong().also { require(it >= 0) })
        }

    fun save(flags: SetupFlags) =
        write(setup, 32) {
            writeByte(1)
            writeBoolean(flags.shown)
            writeBoolean(flags.samsung)
            writeBoolean(flags.hidden)
            writeLong(flags.acknowledged)
        }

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

    private fun write(file: AtomicFile, limit: Int, encode: DataOutputStream.() -> Unit) {
        val buffer = ByteArrayOutputStream()
        DataOutputStream(buffer).use(encode)
        require(buffer.size() <= limit)
        try {
            val output = file.startWrite()
            try {
                buffer.writeTo(output)
                file.finishWrite(output)
            } catch (e: IOException) {
                file.failWrite(output)
                throw e
            }
        } catch (_: IOException) {
            file.delete()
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

    fun save(records: Map<String, Long?>) {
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
            val asked = readUnsignedByte()
            val refused = readLong()
            val warned = readLong()
            val previousBoot = readInt()
            require(asked in 0..1 && refused >= 0 && warned >= -1 && previousBoot >= 0)
            require(previousBoot != boot || warned <= now)
            WatchFlags(asked == 1, refused, warned.takeIf { it >= 0 && previousBoot == boot })
        }

    fun save(flags: WatchFlags) =
        write(settings, 64) {
            writeByte(if (flags.asked) 1 else 0)
            writeLong(flags.refused)
            writeLong(flags.warned ?: -1)
            writeInt(boot)
        }
}
