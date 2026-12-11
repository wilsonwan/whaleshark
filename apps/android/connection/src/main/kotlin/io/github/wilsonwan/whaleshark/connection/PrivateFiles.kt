package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.PosixFilePermission
import java.nio.file.attribute.PosixFilePermissions

private val privateFile =
    PosixFilePermissions.asFileAttribute(
        setOf(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE)
    )

/**
 * Writes [content] to a temporary name in the same folder, mode 0600 from the start, flushes it and
 * renames it onto [target].
 */
internal fun writePrivateFile(target: File, content: ByteArray) {
    val folder = target.toPath().toAbsolutePath().parent
    Files.createDirectories(folder)
    val temporary = Files.createTempFile(folder, ".${target.name}.", ".tmp", privateFile)
    try {
        FileChannel.open(temporary, StandardOpenOption.WRITE).use { channel ->
            val buffer = ByteBuffer.wrap(content)
            while (buffer.hasRemaining()) channel.write(buffer)
            channel.force(true)
        }
        Files.move(temporary, target.toPath(), StandardCopyOption.ATOMIC_MOVE)
    } catch (e: Throwable) {
        Files.deleteIfExists(temporary)
        throw e
    }
}

/** The file's bytes, or null when it holds more than [max]. */
internal fun readAtMost(file: File, max: Int): ByteArray? =
    file.inputStream().use { stream ->
        val bytes = stream.readNBytes(max + 1)
        if (bytes.size > max) null else bytes
    }
