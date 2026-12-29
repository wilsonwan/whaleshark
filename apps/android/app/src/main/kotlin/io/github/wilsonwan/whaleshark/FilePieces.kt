package io.github.wilsonwan.whaleshark

private const val STARTS = 4096
private const val LINE_FEED = '\n'.code.toByte()
private const val CARRIAGE_RETURN = '\r'.code.toByte()

private fun ByteArray.startsCharacter(at: Int) = this[at].toInt() and 0xc0 != 0x80

private fun ByteArray.points(from: Int, to: Int): Int {
    var found = 0
    for (at in from until to) if (startsCharacter(at)) found++
    return found
}

/** One page of a file. To make it takes a while, so it can be done away from the screen. */
internal class FilePiece(text: String) {
    val bytes = text.encodeToByteArray()

    /** How many characters there are, as code points. */
    val points = bytes.points(0, bytes.size)

    /** Where each line feed is. */
    val breaks =
        IntArray(bytes.count { it == LINE_FEED }).also { found ->
            var next = 0
            for (at in bytes.indices) if (bytes[at] == LINE_FEED) found[next++] = at
        }
}

/** The text of a file as UTF-8, in pieces, so that it can grow without being copied. */
internal class FilePieces {
    private class Held(val from: Int, val bytes: ByteArray, val points: Int) {
        val to
            get() = from + bytes.size
    }

    private val held = mutableListOf<Held>()
    private val starts = mutableListOf<IntArray>()

    var size = 0
        private set

    var breaks = 0
        private set

    val lines
        get() = breaks + if (size > 0 && held.last().bytes.last() != LINE_FEED) 1 else 0

    /**
     * Adds whole characters of [piece], at most [room] bytes and up to the line feed that makes it
     * [mostBreaks]. Returns how many bytes it added.
     */
    fun add(piece: FilePiece, room: Int, mostBreaks: Int = Int.MAX_VALUE): Int {
        val bytes = piece.bytes
        var end = minOf(bytes.size, room)
        while (end > 0 && end < bytes.size && !bytes.startsCharacter(end)) end--
        val left = maxOf(0, mostBreaks - breaks)
        if (left == 0) return 0
        if (left <= piece.breaks.size) end = minOf(end, piece.breaks[left - 1] + 1)
        if (end == 0) return 0
        for (at in piece.breaks) {
            if (at >= end) break
            if (breaks % STARTS == 0) starts.add(IntArray(STARTS))
            starts[breaks / STARTS][breaks % STARTS] = size + at + 1
            breaks++
        }
        val kept = if (end == bytes.size) bytes else bytes.copyOf(end)
        val points = if (end == bytes.size) piece.points else kept.points(0, end)
        held.add(Held(size, kept, points))
        size += end
        return end
    }

    /** Takes away what was added after the first [length] bytes, which end a piece. */
    fun cut(length: Int) {
        while (size > length) size = held.removeAt(held.lastIndex).from
        while (breaks > 0 && start(breaks) > length) {
            breaks--
            if (breaks % STARTS == 0) starts.removeAt(starts.lastIndex)
        }
    }

    fun start(line: Int) = if (line == 0) 0 else starts[(line - 1) / STARTS][(line - 1) % STARTS]

    /** Where a line ends, without its line end. */
    fun end(line: Int): Int {
        if (line >= breaks) return size
        val to = start(line + 1) - 1
        return if (to > start(line) && byte(to - 1) == CARRIAGE_RETURN) to - 1 else to
    }

    private fun holder(at: Int): Int {
        val found = held.binarySearch { if (it.to <= at) -1 else if (it.from > at) 1 else 0 }
        return if (found < 0) held.size else found
    }

    private fun byte(at: Int) = held[holder(at)].let { it.bytes[at - it.from] }

    /** Calls [use] with each piece in a range and the part of it that lies there. */
    private inline fun each(from: Int, to: Int, use: (Held, Int, Int) -> Unit) {
        if (from >= to) return
        for (index in holder(from) until held.size) {
            val piece = held[index]
            if (piece.from >= to) break
            use(piece, maxOf(from, piece.from) - piece.from, minOf(to, piece.to) - piece.from)
        }
    }

    fun text(from: Int, to: Int): String {
        val joined = ByteArray(maxOf(0, to - from))
        each(from, to) { piece, first, end ->
            piece.bytes.copyInto(joined, piece.from + first - from, first, end)
        }
        return joined.decodeToString()
    }

    /** Where the first [most] characters of a range end. */
    fun after(most: Int, from: Int, to: Int): Int {
        var left = most
        each(from, to) { piece, first, end ->
            for (at in first until end) if (piece.bytes.startsCharacter(at) && left-- == 0)
                return piece.from + at
        }
        return to
    }

    /** How many characters a range has. */
    fun points(from: Int, to: Int): Int {
        var found = 0
        each(from, to) { piece, first, end ->
            found +=
                if (first == 0 && end == piece.bytes.size) piece.points
                else piece.bytes.points(first, end)
        }
        return found
    }
}
