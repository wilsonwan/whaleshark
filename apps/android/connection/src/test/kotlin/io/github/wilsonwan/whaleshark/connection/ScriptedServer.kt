package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.DecodeResult
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.FrameDecoder
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Message
import io.github.wilsonwan.whaleshark.protocol.PREAMBLE
import io.github.wilsonwan.whaleshark.protocol.ParsedMessage
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.protocol.Request
import io.github.wilsonwan.whaleshark.protocol.encodeMessage
import io.github.wilsonwan.whaleshark.protocol.parseMessage
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

/** The directory examples that the protocol package exports: a story of one server's changes. */
object DirectoryExamples {
    private val root: JsonObject =
        checkNotNull(javaClass.getResourceAsStream("/protocol-examples.json")).use {
            Json.parseToJsonElement(it.readBytes().decodeToString()).jsonObject
        }

    private val subscribeResults =
        root
            .getValue("methods")
            .jsonObject
            .getValue("directory.subscribe")
            .jsonObject
            .getValue("result")
            .jsonArray
            .map { it.jsonObject }

    /** The machine `workstation` and two projects, at seq 3. */
    val everything = subscribeResult(reset = true, seq = 3)

    /** The machine's new name, for a cursor at seq 3. */
    val catchUp = subscribeResult(reset = false, seq = 4) { it.isNotEmpty() }

    val upToDate = subscribeResult(reset = false, seq = 4) { it.isEmpty() }

    val epoch = everything.getValue("epoch").jsonPrimitive.content

    fun cursorParams(seq: Long) =
        root
            .getValue("methods")
            .jsonObject
            .getValue("directory.subscribe")
            .jsonObject
            .getValue("params")
            .jsonArray
            .map { it.jsonObject }
            .single { params ->
                val cursor = params["cursor"]?.jsonObject
                cursor?.getValue("epoch")?.jsonPrimitive?.content == epoch &&
                    cursor.getValue("seq").jsonPrimitive.long == seq
            }

    private fun subscribeResult(
        reset: Boolean,
        seq: Long,
        entities: (List<*>) -> Boolean = { true },
    ) = subscribeResults.single {
        it.getValue("reset").jsonPrimitive.boolean == reset &&
            it.getValue("seq").jsonPrimitive.long == seq &&
            entities(it.getValue("entities").jsonArray) &&
            it.getValue("entities").jsonArray.none { entity ->
                "archivedSessions" in entity.jsonObject.getValue("data").jsonObject
            }
    }

    /** The `directory.changed` event that takes the directory to [seq], from 4. */
    fun change(seq: Long) =
        Event(
            "directory.changed",
            root
                .getValue("events")
                .jsonObject
                .getValue("directory.changed")
                .jsonArray
                .map { it.jsonObject }
                .first { it.getValue("seq").jsonPrimitive.long == seq },
        )
}

fun JsonObject.with(name: String, value: String) = JsonObject(this + (name to JsonPrimitive(value)))

fun event(name: String, number: Int = 0) =
    Event(name, JsonObject(mapOf("number" to JsonPrimitive(number))))

/** The server's side of the protocol for any number of links, written with the protocol module. */
class ScriptedServer {
    /** The first message of each link. */
    @Volatile
    var greeting: Message =
        Hello(1, listOf("files.transfer"), AppInfo("whaleshark-server", "3.2.1"))

    /** Null leaves the request unanswered. */
    @Volatile var answer: (Request) -> Reply? = ::answerFromExamples

    /** A restarted server has another. */
    @Volatile var epoch = DirectoryExamples.epoch

    val received = CopyOnWriteArrayList<Message>()
    val links = Channel<Link>(Channel.UNLIMITED)

    val requests: List<Request>
        get() = received.filterIsInstance<Request>()

    fun answerFromExamples(request: Request): Reply =
        when (request.method) {
            "ping" -> Reply.Success(request.id, JsonObject(emptyMap()))
            "directory.subscribe" -> Reply.Success(request.id, directoryFrom(request))
            else ->
                Reply.Failure(request.id, ReplyError(ErrorCodes.UNKNOWN_METHOD, "No such method"))
        }

    private fun directoryFrom(request: Request): JsonObject {
        val cursor = request.params.jsonObject["cursor"]?.jsonObject
        return when {
            cursor == null || cursor.getValue("epoch").jsonPrimitive.content != epoch ->
                DirectoryExamples.everything.with("epoch", epoch)
            cursor.getValue("seq").jsonPrimitive.long == 3L -> DirectoryExamples.catchUp
            else -> DirectoryExamples.upToDate
        }
    }

    inner class Link(private val out: (ByteArray) -> Unit, private val hangUp: () -> Unit = {}) {
        private val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH)

        fun greet() {
            out(PREAMBLE + encodeMessage(greeting))
            links.trySend(this)
        }

        fun receive(bytes: ByteArray) {
            decoder.push(bytes)
            while (true) {
                val decoded = decoder.next() as? DecodeResult.Message ?: return
                val message = (parseMessage(decoded.body) as ParsedMessage.Known).message
                received.add(message)
                if (message is Request) answer(message)?.let { send(it) }
            }
        }

        /** Sends [messages] as one piece of the stream. */
        @Synchronized
        fun send(vararg messages: Message) {
            out(messages.map(::encodeMessage).reduce(ByteArray::plus))
        }

        fun hangUp() = hangUp.invoke()
    }

    /** Relays to this server after the status line, as `attach` does. */
    fun behind(stderr: String = ""): CommandBehaviour =
        scripted(
            stderr = stderr.toByteArray(),
            peer = { command ->
                val link =
                    Link(
                        out = {
                            command.stdout.write(it)
                            command.stdout.flush()
                        },
                        hangUp = { command.stdin.close() },
                    )
                link.greet()
                val buffer = ByteArray(32 * 1024)
                while (true) {
                    val read =
                        try {
                            command.stdin.read(buffer)
                        } catch (_: IOException) {
                            -1
                        }
                    if (read < 0) break
                    link.receive(buffer.copyOf(read))
                }
            },
        )
}
