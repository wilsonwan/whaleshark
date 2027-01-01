package io.github.wilsonwan.whaleshark.protocol

import java.net.URI
import java.nio.ByteBuffer
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A terminal's size in characters, which the server takes within [fitting]. */
data class TerminalSize(val cols: Int, val rows: Int) {
    /** The nearest size that the server takes. */
    fun fitting() = TerminalSize(cols.coerceIn(COLS), rows.coerceIn(ROWS))

    companion object {
        val COLS = 20..400
        val ROWS = 5..200
    }
}

/** How a shell ended: with a [code], or by a [signal]. */
data class TerminalExit(val code: Long?, val signal: String?)

enum class TerminalState {
    RUNNING,
    EXITED,
    /** The program that held it stopped, so that nothing of it is left. */
    LOST,
}

/** [title] is what a program in it printed, so it is never to be trusted. */
data class TerminalRecord(
    val id: String,
    val session: String?,
    val name: String,
    val title: String?,
    val job: String?,
    val byAgent: Boolean,
    val size: TerminalSize,
    val state: TerminalState,
    val exit: TerminalExit?,
    val createdAt: Long,
    val commandLine: String? = null,
    val foreground: String? = null,
    val shellWarning: String? = null,
) {
    fun sameAs(other: TerminalRecord) = id == other.id && createdAt == other.createdAt
}

/**
 * What a terminal that this connection attached prints, or what a device shows, in the order the
 * server sent it.
 */
sealed interface TerminalOutput {
    /** A piece of the last [Snapshot], or of the output after it, or a frame of a device. */
    class Bytes(val transfer: Long, val bytes: ByteArray) : TerminalOutput

    /** The next [size] bytes of the transfer redraw the whole terminal. */
    data class Snapshot(val transfer: Long, val size: Int) : TerminalOutput

    /** Something that starts a snapshot could not be read, for a transfer that is not known. */
    data object Unreadable : TerminalOutput
}

/**
 * What a terminal shows, the oldest line first. With [cut] older lines can be missing, as the
 * server gives only the newest ones.
 */
data class TerminalText(val lines: List<String>, val cut: Boolean)

/** Feature of servers that give the lines of a terminal as text. */
const val TERMINAL_READ = "terminal-read"

data class AttachedTerminal(val terminal: TerminalRecord, val snapshotSize: Int)

const val MAX_TERMINAL_INPUT_BYTES = 65_536
const val MAX_TRANSFER = 4_294_967_295L

private const val MAX_TERMINALS = 32
private const val MAX_READ_LINES = 1000
private const val MAX_READ_LENGTH = 64 * 1024
private const val MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024
private val terminalId = Regex("[A-Za-z0-9-]{1,64}")

internal fun Fields.terminalId(key: String) = match(key, terminalId)

private fun Fields.within(key: String, range: IntRange): Int {
    val count = count(key)
    if (count !in range.first..range.last) invalid(at(key), "expected $range")
    return count.toInt()
}

internal fun Fields.transfer(): Long {
    val transfer = count("transfer")
    if (transfer !in 1..MAX_TRANSFER) invalid(at("transfer"), "invalid transfer")
    return transfer
}

private fun Fields.snapshotSize() = within("snapshotBytes", 0..MAX_SNAPSHOT_BYTES)

private fun Fields.printed(): List<String> {
    val lines = array("lines")
    if (lines.size > MAX_READ_LINES) invalid(at("lines"), "expected at most $MAX_READ_LINES lines")
    var left = MAX_READ_LENGTH
    return lines.mapIndexed { i, line ->
        readString(line, "${at("lines")}[$i]").also {
            left -= it.length
            if (left < 0) invalid(at("lines"), "expected at most $MAX_READ_LENGTH characters")
        }
    }
}

private fun readTerminal(f: Fields): TerminalRecord {
    val target = f.fields("target")
    val state = f.one("state", "running", "exited", "lost")
    val exit =
        f.optional("exit") { value, path ->
            val exit = Fields(readObject(value, path), path)
            TerminalExit(
                exit.nullable("code", ::readInteger),
                exit.nullable("signal") { signal, at -> readText(signal, at, 32) },
            )
        }
    if ((state == "exited") != (exit != null))
        invalid(f.at("exit"), "expected exit exactly when the state is exited")
    return TerminalRecord(
        f.terminalId("id"),
        target.optional("session") { value, path ->
            readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
        },
        f.text("name", 32),
        f.nullable("title") { value, path -> readText(value, path, 200) },
        f.optional("job") { value, path -> readText(value, path, 60) },
        f.string("startedBy") == "agent",
        TerminalSize(f.within("cols", TerminalSize.COLS), f.within("rows", TerminalSize.ROWS)),
        TerminalState.valueOf(state.uppercase()),
        exit,
        f.count("createdAt"),
        f.optional("command") { _, _ -> f.fields("command").text("line", 1024) },
        f.optional("foreground") { value, path ->
            readText(value, path, ProtocolLimits.MAX_PORT_PROGRAM_LENGTH)
        },
        f.optional("shellWarning") { value, path -> readText(value, path, 128) },
    )
}

object TerminalMethods {
    private fun terminal(f: Fields) = readTerminal(f.fields("terminal"))

    val list =
        SessionMethod("terminals.list") {
            it.list("terminals", max = MAX_TERMINALS, read = ::readTerminal)
        }
    val create = SessionMethod("terminals.create", ::terminal)
    val attach =
        SessionMethod("terminals.attach") { AttachedTerminal(terminal(it), it.snapshotSize()) }
    val detach = SessionMethod("terminals.detach") { Unit }
    val input = SessionMethod("terminals.input") { Unit }
    val read =
        SessionMethod("terminals.read") {
            TerminalText(it.printed(), it.boolean("cut"))
        }
    val resize = SessionMethod("terminals.resize", ::terminal)
    val close = SessionMethod("terminals.close") { Unit }
}

/** What an event says of the terminals. */
sealed interface TerminalChange {
    data class Changed(val terminal: TerminalRecord) : TerminalChange

    data class Removed(val id: String) : TerminalChange
}

const val TERMINAL_OPEN_PAGE = "terminal-open-page"
private const val OPEN_PAGE = "terminals.openPage"

data class TerminalPage(val terminal: String, val transfer: Long, val url: String)

private val pageOrigin =
    Regex(
        """^https?://(\[[0-9a-f:.]+]|[^/?#:@\[\]<>^|]+)(?::([0-9]+))?(?=[/?#]|$)""",
        RegexOption.IGNORE_CASE,
    )
private val badPageEscape = Regex("""%(?![0-9a-fA-F]{2})|\p{Cs}""")

private fun validPageUrl(url: String): Boolean {
    if (
        url.any { it.isWhitespace() || it.isISOControl() || it in "\\\ufeff" } ||
            badPageEscape.containsMatchIn(url)
    )
        return false
    val match = pageOrigin.find(url) ?: return false
    val (host, port) = match.destructured
    if (port.isNotEmpty() && port.toIntOrNull() !in 1..65535) return false
    // URI rejects some browser paths and requires a DNS name for getHost().
    if (host.startsWith('[')) return runCatching { URI("http://$host").host }.getOrNull() != null
    if ('%' !in host) return true
    val decoded = runCatching { URI("http://$host").authority }.getOrNull() ?: return false
    return decoded.none { it.isWhitespace() || it.isISOControl() || it in "/:?#@\\[]<>^|%\ufffd" }
}

private fun readPage(f: Fields): TerminalPage {
    val url = f.text("url", 2048)
    if (!validPageUrl(url)) invalid(f.at("url"), "expected a web address without credentials")
    return TerminalPage(f.terminalId("terminal"), f.transfer(), url)
}

fun readTerminalPage(event: Event): TerminalPage? =
    if (event.name == OPEN_PAGE) readPage(Fields(event.data, "data")) else null

internal const val TERMINAL_RESYNC = "terminals.resync"

internal val terminalReaders =
    mapOf<String, (Fields) -> KnownEvent>(
        "terminals.changed" to
            {
                KnownEvent.TerminalsChanged(
                    TerminalChange.Changed(readTerminal(it.fields("terminal")))
                )
            },
        "terminals.removed" to
            {
                KnownEvent.TerminalsChanged(TerminalChange.Removed(it.terminalId("terminal")))
            },
        OPEN_PAGE to { KnownEvent.TerminalPageRequested(readPage(it)) },
        TERMINAL_RESYNC to
            {
                it.count("offset")
                KnownEvent.TerminalRedrawn(
                    TerminalOutput.Snapshot(it.transfer(), it.snapshotSize())
                )
            },
    )

/** What [event] says of the terminals, or null when it is about something else. */
fun readTerminalChange(event: Event): TerminalChange? =
    if (event.name == TERMINAL_RESYNC || event.name == OPEN_PAGE) null
    else
        (terminalReaders[event.name]?.invoke(Fields(event.data, "data"))
                as? KnownEvent.TerminalsChanged)
            ?.change

/** The transfer and the bytes of a data frame, or null when it is not valid. */
internal fun readOutputBytes(body: ByteArray): TerminalOutput.Bytes? {
    if (body.size !in TRANSFER_LENGTH + 1..TRANSFER_LENGTH + ProtocolLimits.MAX_DATA_BYTES)
        return null
    val transfer =
        (0 until TRANSFER_LENGTH).fold(0L) { number, i ->
            (number shl 8) or (body[i].toLong() and 0xff)
        }
    return if (transfer == 0L) null
    else TerminalOutput.Bytes(transfer, body.copyOfRange(TRANSFER_LENGTH, body.size))
}

private const val TRANSFER_LENGTH = 4

internal fun encodeDataFrame(transfer: Long, data: ByteArray): ByteArray {
    require(transfer in 1..MAX_TRANSFER)
    require(data.size in 1..ProtocolLimits.MAX_DATA_BYTES)
    val body = ByteBuffer.allocate(TRANSFER_LENGTH + data.size)
    return encodeFrame(DATA_KIND, body.putInt(transfer.toInt()).put(data).array())
}

/**
 * Whether [text] can be sent to a terminal in one call. Control characters can; half of a pair of
 * UTF-16 units cannot.
 */
fun validTerminalInput(text: String): Boolean {
    var bytes = 0
    var at = 0
    while (at < text.length) {
        val point = text.codePointAt(at)
        if (point in 0xd800..0xdfff) return false
        bytes += utf8Length(point)
        if (bytes > MAX_TERMINAL_INPUT_BYTES) return false
        at += Character.charCount(point)
    }
    return bytes > 0
}

fun utf8Length(codePoint: Int) =
    when {
        codePoint < 0x80 -> 1
        codePoint < 0x800 -> 2
        codePoint < 0x10000 -> 3
        else -> 4
    }

private fun JsonObjectBuilder.terminal(id: String) {
    require(terminalId.matches(id))
    put("terminal", id)
}

private fun JsonObjectBuilder.size(size: TerminalSize) {
    require(size == size.fitting())
    put("cols", size.cols)
    put("rows", size.rows)
}

internal fun JsonObjectBuilder.transfer(transfer: Long) {
    require(transfer in 1..MAX_TRANSFER)
    put("transfer", transfer)
}

/** Also asks for the events about every terminal, until the connection ends. */
fun listTerminals(target: FileTarget) =
    SessionCall(
        TerminalMethods.list,
        buildJsonObject {
            fileTarget(target)
            put("watch", true)
        },
    )

fun createTerminal(target: FileTarget, size: TerminalSize, command: FolderCommand? = null) =
    SessionCall(
        TerminalMethods.create,
        buildJsonObject {
            fileTarget(target)
            if (command != null) put("command", command.json())
            size(size)
        },
    )

/** [transfer] is a number that no other transfer of the connection has, uploads included. */
fun attachTerminal(id: String, transfer: Long) =
    SessionCall(
        TerminalMethods.attach,
        buildJsonObject {
            terminal(id)
            transfer(transfer)
        },
    )

fun detachTerminal(transfer: Long) =
    SessionCall(TerminalMethods.detach, buildJsonObject { transfer(transfer) })

fun typeInTerminal(id: String, text: String) =
    SessionCall(
        TerminalMethods.input,
        buildJsonObject {
            require(validTerminalInput(text))
            terminal(id)
            put("data", text)
        },
    )

fun readTerminalText(target: FileTarget, id: String) =
    SessionCall(
        TerminalMethods.read,
        buildJsonObject {
            fileTarget(target)
            terminal(id)
        },
    )

fun resizeTerminal(id: String, size: TerminalSize) =
    SessionCall(
        TerminalMethods.resize,
        buildJsonObject {
            terminal(id)
            size(size)
        },
    )

fun closeTerminal(id: String): SessionCall<Unit> =
    SessionCall(TerminalMethods.close, buildJsonObject { terminal(id) })
