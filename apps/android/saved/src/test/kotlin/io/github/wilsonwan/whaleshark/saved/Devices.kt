@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

internal const val NOW = 1_790_000_000_000

internal fun JsonObject.list(name: String) = getValue(name).jsonArray.map { it.jsonObject }

internal fun text(value: String): JsonElement = JsonPrimitive(value)

internal class MemoryStorage(val texts: MutableMap<String, String> = linkedMapOf()) :
    SettingsStorage {
    override suspend fun load() = texts.toMap()

    override fun save(key: String, text: String?) {
        if (text == null) texts -= key else texts[key] = text
    }

    fun value(name: String) = parsed(texts["setting.$name"])?.jsonObject?.get("value")

    fun stamp(name: String) = readKept(parsed(texts["setting.$name"]))?.stamp

    fun earlier(name: String, value: JsonElement) = apply {
        texts["setting.$name"] = JsonObject(mapOf("value" to value)).toString()
    }
}

internal val syncExamples: JsonObject by lazy {
    val stream =
        checkNotNull(MemoryStorage::class.java.getResourceAsStream("/protocol-examples.json"))
    Json.parseToJsonElement(stream.use { it.readBytes().decodeToString() })
        .jsonObject
        .getValue("settingsSync")
        .jsonObject
}

/** A phone of the person at the test's own time. */
internal suspend fun TestScope.phone(
    storage: MemoryStorage = MemoryStorage(),
    scope: CoroutineScope = backgroundScope,
) = SharedSettings(storage, scope) { NOW + testScheduler.currentTime }.apply { load() }

internal fun TestScope.computer(keeps: Boolean = true) =
    FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.settings())).apply {
        if (keeps) keepsSettings()
    }

internal suspend fun TestScope.meet(phone: SharedSettings, id: String, computer: FakeMachine) {
    phone.follow(id, computer)
    if (computer.directory.snapshot.value.entities.isEmpty()) computer.connect()
    runCurrent()
}

/** Each put, as the settings by name. */
internal fun FakeMachine.puts(): List<Map<String, JsonElement>> =
    calls
        .filter { it.method == "savedSettings.put" }
        .map { call ->
            (call.params as JsonObject).list("settings").associate {
                (it.getValue("name") as JsonPrimitive).content to it.getValue("value")
            }
        }

internal fun texts(vararg texts: String) = JsonArray(texts.map(::JsonPrimitive))

internal fun MemoryStorage.kept(): Map<String, JsonElement> =
    texts.keys
        .filter { it.startsWith("setting.") }
        .map { it.removePrefix("setting.") }
        .associateWith { checkNotNull(value(it)) }
