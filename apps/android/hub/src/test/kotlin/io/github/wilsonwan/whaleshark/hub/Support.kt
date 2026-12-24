package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.QuietConnection
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

internal const val KILN = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10"
internal const val LAMP = "2e1d7b41-6f2a-4c58-8b0d-1a3c5e7f9d21"
internal const val DESK = "3d2c6a30-5e19-4b47-a9fc-2b4d6f8e0c32"
internal const val KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

internal class MemoryStorage(val texts: MutableMap<String, String> = linkedMapOf()) :
    SettingsStorage {
    override suspend fun load() = texts.toMap()

    override fun save(key: String, text: String?) {
        if (text == null) texts -= key else texts[key] = text
    }
}

internal suspend fun choice(
    storage: MemoryStorage = MemoryStorage(),
    shared: MemoryStorage = MemoryStorage(),
    scope: CoroutineScope? = null,
): Pair<HubChoice, SharedSettings> {
    val settings = SharedSettings(shared, scope).also { it.load() }
    return HubChoice(storage, settings).also { it.load() } to settings
}

/** What the hub answers when one notice waits there. */
internal fun kept(epoch: String, seq: Long) =
    json(
        """{"epoch":"$epoch","seq":$seq,"notices":[{"seq":$seq,"computer":"$LAMP","notice":{"id":"3f1c2b7a-9d4e-4f60-8a15-6b2c7d8e9f01","session":"s","ended":true}}]}"""
    )

internal fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

/** A hub that answers what a test tells it to. */
internal class ScriptedHub(override val features: List<String> = listOf("hub")) : QuietConnection {
    override val events = MutableSharedFlow<Event>()
    var alive = true
    var checks = 0
    val calls = mutableListOf<JsonObject>()
    val ended = CompletableDeferred<Unit>()
    var follow = { json("""{"epoch":"e","seq":0,"notices":[]}""") }

    override suspend fun <T> request(call: SessionCall<T>): T {
        calls += call.params
        return call.method.result(follow())
    }

    override suspend fun answers(): Boolean {
        checks++
        return alive
    }
}
