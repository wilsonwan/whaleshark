package io.github.wilsonwan.whaleshark.connection

import java.io.ByteArrayOutputStream
import java.io.IOException

private const val LONGEST_HEAD = 256 * 1024

/** The first line and the fields of an HTTP/1.1 message, with [rest], the first of its body. */
internal class HttpHead(val start: String, val fields: List<Field>, val rest: ByteArray) {
    class Field(val name: String, val value: String) {
        fun named(other: String) = name.equals(other, ignoreCase = true)
    }

    operator fun get(name: String) = fields.firstOrNull { it.named(name) }?.value

    fun with(start: String, without: Set<String>, added: Map<String, String>): ByteArray {
        val left = without + added.keys.map { it.lowercase() }
        val lines =
            fields.filter { it.name.lowercase() !in left }.map { "${it.name}: ${it.value}" } +
                added.map { (name, value) -> "$name: $value" }
        return (listOf(start) + lines)
            .joinToString("\r\n", postfix = "\r\n\r\n")
            .toByteArray(Charsets.ISO_8859_1)
    }

    companion object {
        /**
         * Reads up to the empty line after the fields. [first] was read before. Null when [read]
         * ends before anything came.
         */
        suspend fun read(
            first: ByteArray = ByteArray(0),
            read: suspend () -> ByteArray?,
        ): HttpHead? {
            val seen = ByteArrayOutputStream()
            seen.write(first)
            while (true) {
                val bytes = seen.toByteArray()
                val end = endOfHead(bytes)
                if (end != null) return parse(bytes, end)
                if (bytes.size > LONGEST_HEAD) throw IOException("The head is too long")
                val more = read()
                if (more == null && bytes.isEmpty()) return null
                seen.write(more ?: throw IOException("The head was cut"))
            }
        }

        /** Where the body starts. Some programs end a line without the carriage return. */
        private fun endOfHead(bytes: ByteArray): Int? {
            for (at in 1 until bytes.size) {
                if (bytes[at] != LF) continue
                if (bytes[at - 1] == LF) return at + 1
                if (at > 1 && bytes[at - 1] == CR && bytes[at - 2] == LF) return at + 1
            }
            return null
        }

        private fun parse(bytes: ByteArray, end: Int): HttpHead {
            val lines =
                String(bytes, 0, end, Charsets.ISO_8859_1).split('\n').map { it.trimEnd('\r') }
            val fields =
                lines
                    .drop(1)
                    .filter { it.isNotEmpty() }
                    .map { line ->
                        val name = line.substringBefore(':', "")
                        if (name.isEmpty() || name.any { it <= ' ' || it == '\u007f' })
                            throw IOException("A field has no name")
                        Field(name, line.substringAfter(':').trim())
                    }
            return HttpHead(lines.first(), fields, bytes.copyOfRange(end, bytes.size))
        }

        private const val LF = '\n'.code.toByte()
        private const val CR = '\r'.code.toByte()
    }
}
