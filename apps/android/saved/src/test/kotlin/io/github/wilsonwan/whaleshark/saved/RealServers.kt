package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.protocol.ClientConnection
import io.github.wilsonwan.whaleshark.protocol.ConnectionState
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import java.io.File
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.SocketChannel
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

/** Real servers in a temporary folder and one desktop app, which a program of ours runs. */
internal class RealServers : AutoCloseable {
    private val program =
        ProcessBuilder("node", "tests/android-settings.ts")
            .directory(File(checkNotNull(System.getProperty("whaleshark.repository"))))
            .redirectError(ProcessBuilder.Redirect.INHERIT)
            .start()
    private val writer = program.outputStream.bufferedWriter()
    private val reader = program.inputStream.bufferedReader()

    suspend fun ask(command: String, vararg args: JsonElement): JsonElement =
        withContext(Dispatchers.IO) {
            writer.write(JsonArray(listOf(text(command)) + args).toString())
            writer.newLine()
            writer.flush()
            val answer = checkNotNull(reader.readLine()) { "The program ended" }
            val json = Json.parseToJsonElement(answer).jsonObject
            checkNotNull(json["value"]) { "$command failed: ${json["error"]}" }
        }

    suspend fun ask(command: String, computer: String) = ask(command, text(computer))

    /** Every setting the desktop app keeps, by name. */
    suspend fun onDesktop(): Map<String, JsonElement> = ask("kept").jsonObject

    override fun close() {
        writer.close()
        if (!program.waitFor(20, TimeUnit.SECONDS)) program.destroyForcibly()
    }
}

/** The phone's connection to a real server, over the socket that its SSH command would use. */
internal class SocketMachine(private val scope: CoroutineScope, private val socket: String) :
    MachineLink {
    override val state = MutableStateFlow<MachineState>(MachineState.Idle)
    override val directory = DirectoryStore(scope)
    override val events = MutableSharedFlow<Event>()
    private var client: ClientConnection? = null
    private var channel: SocketChannel? = null
    private var number = 0L

    suspend fun connect() {
        val open = SocketChannel.open(UnixDomainSocketAddress.of(socket))
        val delivered = ArrayDeque<Event>()
        val connection =
            ClientConnection(
                { bytes ->
                    val buffer = ByteBuffer.wrap(bytes)
                    while (buffer.hasRemaining()) open.write(buffer)
                },
                "1",
                listOf(SavedSettings.FEATURE, "favorites"),
            )
        connection.addEventMessageListener(delivered::add)
        channel = open
        client = connection
        directory.follow(connection)
        connection.open()
        scope.launch {
            val buffer = ByteBuffer.allocate(64 * 1024)
            while (
                withContext(Dispatchers.IO) { runCatching { open.read(buffer.clear()) } }
                    .getOrDefault(-1) >= 0
            ) {
                buffer.flip()
                connection.receive(ByteArray(buffer.remaining()).also(buffer::get))
                while (delivered.isNotEmpty()) events.emit(delivered.removeFirst())
            }
            connection.streamClosed()
            if (client === connection) state.value = MachineState.Idle
        }
        val answered =
            connection.state.first { it != ConnectionState.AwaitingHello } as ConnectionState.Open
        directory.subscribe()
        state.value =
            MachineState.Connected(
                answered.serverHello.app,
                answered.features,
                emptyList(),
                number++,
            )
    }

    fun disconnect() {
        client = null
        channel?.close()
        state.value = MachineState.Idle
    }

    override suspend fun upload(connection: MachineState.Connected, upload: Upload): JsonObject =
        error("The settings need no upload")

    override suspend fun call(method: String, params: JsonObject) =
        (client ?: throw NotConnectedException()).call(method, params)

    /** Every setting the server keeps, by name. */
    suspend fun kept(): Map<String, JsonElement> {
        val call = SavedSettings.subscribe()
        return call.method.result(call(call.method.name, call.params)).associate {
            it.name to it.value
        }
    }
}

internal fun MemoryStorage.kept(): Map<String, JsonElement> =
    texts.keys
        .filter { it.startsWith("setting.") }
        .map { it.removePrefix("setting.") }
        .associateWith { checkNotNull(value(it)) }

/** Reads until the result [suits], and fails with the last one after a while. */
internal suspend fun <T> eventually(what: String, read: suspend () -> T, suits: (T) -> Boolean): T {
    var last = read()
    withTimeoutOrNull(15_000) {
        while (!suits(last)) {
            delay(20)
            last = read()
        }
    }
    if (!suits(last)) throw AssertionError("$what never came; the last was $last")
    return last
}
