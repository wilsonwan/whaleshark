package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.Event
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertTrue

internal fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content

internal fun JsonObject.number(key: String) = getValue(key).jsonPrimitive.long

internal fun JsonObject.with(key: String, value: JsonElement) = JsonObject(this + (key to value))

internal fun FakeMachine.calls(name: String) =
    calls.filter { it.method == name }.map { it.params.jsonObject }

internal fun FakeMachine.session(id: String = "s") =
    directory.snapshot.value.entities.getValue(EntityKey("session", id)).data as EntityData.Session

internal fun FakeMachine.summary(id: String = "s") = checkNotNull(session(id).request)

internal fun TestScope.testActions(
    link: MachineLink,
    scope: CoroutineScope = backgroundScope,
    log: (String) -> Unit = {},
    random: () -> Double = Math::random,
) = SessionActions(link, { "Demo" }, scope, StandardTestDispatcher(testScheduler), random, log)

internal fun TestScope.settle() = testScheduler.runCurrent()

internal suspend fun TestScope.fake(
    ids: List<String> = listOf("s"),
    rows: List<JsonObject> = emptyList(),
): FakeMachine {
    val machine =
        FakeMachine(
            backgroundScope,
            listOf(FakeMachine.project()) + ids.map { FakeMachine.session(it) },
            mapOf("s" to rows),
        )
    machine.connect()
    return machine
}

internal fun row(seq: Int, rev: Int = seq, text: String = "item-$rev") = buildJsonObject {
    put("kind", "user")
    put("id", "item-$seq")
    put("seq", seq)
    put("time", seq)
    put("rev", rev)
    put("text", text)
}

internal fun change(
    previous: Int,
    seq: Int,
    vararg rows: JsonObject,
    epoch: String = "epoch-1",
    session: String = "s",
) =
    Event(
        "timeline.changed",
        buildJsonObject {
            put("session", session)
            put("epoch", epoch)
            put("seq", seq)
            put("previous", previous)
            put("items", JsonArray(rows.toList()))
        },
    )

internal fun <T> SessionResult<T>.success(): T {
    assertTrue("$this", this is SessionResult.Success)
    return (this as SessionResult.Success).value
}

internal val examples by lazy {
    val stream =
        checkNotNull(FakeMachine::class.java.getResourceAsStream("/protocol-examples.json"))
    Json.parseToJsonElement(stream.use { it.readBytes().decodeToString() }).jsonObject
}
