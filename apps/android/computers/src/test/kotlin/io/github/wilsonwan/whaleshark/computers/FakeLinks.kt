package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOutcome
import io.github.wilsonwan.whaleshark.protocol.AccessRequest
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun listed(index: Int, name: String) =
    ListedComputer(
        "${index}f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
        name,
        null,
        "ada",
        listOf(ListedAddress("192.0.2.$index", 22)),
        listOf(ListedKey("ssh-ed25519", "KEY$index")),
    )

internal val lathe = listed(1, "Lathe")
internal val kiln = listed(2, "Kiln")
internal val press = listed(3, "Press")
internal val requestId = "a".repeat(32)

internal fun json(vararg fields: Pair<String, String>) =
    JsonObject(fields.associate { (key, value) -> key to JsonPrimitive(value) })

private typealias Answer = (JsonObject) -> JsonObject?

internal class FakeLink(
    override val computer: ListedComputer,
    private val calls: MutableList<Call>,
) : ComputerLink {
    override val connection = computer.name
    override var requests = emptyList<AccessRequest>()
    val answers = mutableMapOf<String, Answer>()

    override suspend fun <T : Any> request(call: SessionCall<T>): T? {
        val method = call.method.name
        calls += Call(computer.name, method, call.params)
        val answer = answers[method] ?: { JsonObject(emptyMap()) }
        return answer(call.params)?.let(call.method::result)
    }
}

internal data class Call(val computer: String, val method: String, val params: JsonObject)

/** Connections whose servers answer as the test says. */
internal class FakeLinks : ComputerLinks {
    private val open = mutableListOf<FakeLink>()
    private val changes = Listeners<() -> Unit>()
    private val asked = Listeners<(ComputerLink, Access.Heard) -> Unit>()
    val calls = mutableListOf<Call>()
    var old = false

    override fun all() = open.toList()

    override fun hasOld() = old

    override fun onChange(listener: () -> Unit) = changes.add(listener)

    override fun onAsked(listener: (ComputerLink, Access.Heard) -> Unit) = asked.add(listener)

    fun of(method: String) = calls.filter { it.method == method }

    fun change() = changes.each { it() }

    /** A server that carries requests. */
    fun add(computer: ListedComputer): FakeLink {
        val link = FakeLink(computer, calls)
        link.answers["access.ask"] = { json("request" to requestId) }
        link.answers["access.agree"] = { JsonObject(mapOf("value" to it.getValue("value"))) }
        link.answers["phones.letIn"] = { json("state" to "let-in") }
        open += link
        change()
        return link
    }

    fun drop(link: FakeLink) {
        open -= link
        change()
    }

    fun offer(link: ComputerLink, value: String = Access.random()): String {
        asked.each { it(link, Access.Heard.Offered(requestId, value)) }
        return value
    }

    fun end(link: ComputerLink, outcome: AccessOutcome) = asked.each {
        it(link, Access.Heard.Ended(requestId, outcome))
    }
}
