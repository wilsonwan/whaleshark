package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.Event
import kotlinx.serialization.json.*

/** Reading aloud on [machine]: each sentence of a text is a piece of two samples, 1 and 2. */
class FakeReadAloud(private val machine: FakeMachine) {
    var state = buildJsonObject {
        putJsonObject("model") {
            put("id", "kokoro")
            put("name", "Kokoro")
            put("bytes", 103_000_000)
            put("licence", "Apache-2.0")
            putJsonObject("download") { put("state", "ready") }
        }
        putJsonArray("voices") {
            for (name in listOf("Heart", "Michael")) addJsonObject {
                put("id", name.lowercase())
                put("name", name)
                put("language", "American English")
            }
        }
        putJsonObject("engine") { put("state", "stopped") }
    }

    val open = linkedMapOf<String, Int>()
    private var count = 0
    private val asked = mutableMapOf<String, List<String>>()

    init {
        machine.features = machine.features + "read-aloud"
        machine.answers("readAloud.subscribe") { state }
        for (method in
            listOf(
                "download",
                "cancelDownload",
                "deleteModel",
                "configure",
                "setKey",
                "removeKey",
                "consent",
            )) machine.answers("readAloud.$method") { JsonObject(emptyMap()) }
        machine.answers("readAloud.start") { params ->
            val text = params.getValue("text").jsonPrimitive.content
            val lines = text.split(". ")
            val id = "r${++count}"
            open[id] = 0
            asked[id] = lines
            var at = 0
            buildJsonObject {
                put("reading", id)
                putJsonArray("pieces") {
                    for (line in lines) addJsonObject {
                        put("start", at)
                        put("end", minOf(at + line.length + 1, text.length))
                        at += line.length + 2
                    }
                }
            }
        }
        machine.answers("readAloud.next") { params ->
            val id = params.getValue("reading").jsonPrimitive.content
            val piece = open.getValue(id)
            val last = piece == asked.getValue(id).lastIndex
            if (last) open -= id else open[id] = piece + 1
            buildJsonObject {
                put("piece", piece)
                put("audio", "AQACAA==")
                put("last", last)
            }
        }
        machine.answers("readAloud.stop") { params ->
            open -= params.getValue("reading").jsonPrimitive.content
            JsonObject(emptyMap())
        }
    }

    /** Gives the server cloud services, and [change]s Groq from having neither key nor consent. */
    fun cloud(change: Map<String, JsonElement> = emptyMap()) {
        fun service(id: String, models: Boolean) = buildJsonObject {
            put("id", id)
            put("keySet", false)
            put("consented", false)
            put("hasModels", models)
            put("model", if (models) JsonPrimitive("speech-1") else JsonNull)
            put("voice", "eve")
        }
        state =
            JsonObject(
                state +
                    ("cloud" to
                        buildJsonObject {
                            put("customAddress", JsonNull)
                            put(
                                "services",
                                JsonArray(
                                    listOf(
                                        service("xai", false),
                                        JsonObject(service("groq", true) + change),
                                        service("custom", true),
                                    )
                                ),
                            )
                        })
            )
    }

    suspend fun changed() = machine.emit(Event("readAloud.changed", state))
}
