package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

private fun JsonObject.with(vararg values: Pair<String, JsonElement>) = JsonObject(this + values)

/** The MCP servers of a [FakeMachine], with the keys and sign-ins that a real one keeps. */
class ScriptedMcp {
    class Refused(val code: String, message: String) : Exception(message)

    companion object {
        const val PAGE = "https://login.example.com/authorize"

        private fun names(names: List<String>) = JsonArray(names.map(::JsonPrimitive))

        private fun values(values: Map<String, String>) =
            JsonObject(values.mapValues { JsonPrimitive(it.value) })

        fun remote(
            url: String = "https://docs.example.com/mcp",
            signIn: Boolean = false,
            keys: List<String> = emptyList(),
            headers: Map<String, String> = emptyMap(),
            clientId: String? = null,
        ) = buildJsonObject {
            put("kind", "http")
            put("url", url)
            put("headers", values(headers))
            put("auth", if (signIn) "oauth" else "none")
            clientId?.let { put("clientId", it) }
            put("secretHeaders", names(keys))
        }

        fun program(
            command: String = "npx",
            args: List<String> = emptyList(),
            keys: List<String> = emptyList(),
            env: Map<String, String> = emptyMap(),
        ) = buildJsonObject {
            put("kind", "command")
            put("command", command)
            put("args", names(args))
            put("env", values(env))
            put("secretEnv", names(keys))
        }

        fun offer(name: String, transport: JsonObject) = buildJsonObject {
            put("name", name)
            put("transport", listed(transport) { false })
        }

        private fun listed(transport: JsonObject, set: (String) -> Boolean): JsonObject {
            val key = if (transport.text("kind") == "http") "secretHeaders" else "secretEnv"
            val secrets = buildJsonArray {
                for (name in transport.getValue(key).jsonArray) addJsonObject {
                    put("name", name)
                    put("set", set(name.jsonPrimitive.content))
                }
            }
            val listed = transport.with(key to secrets)
            return if ("clientId" !in transport) listed
            else listed.with("clientSecretSet" to JsonPrimitive(set("clientSecret")))
        }
    }

    private class Kept(
        val id: String,
        var name: String,
        var enabled: Boolean,
        var transport: JsonObject,
        var updatedAt: Long = 1,
        val keys: MutableSet<String> = mutableSetOf(),
        var signedIn: Boolean = false,
    )

    private val kept = mutableListOf<Kept>()
    private var switches = listOf<JsonObject>()
    private var time = 1L

    /** What a scan of the agents' settings gives. */
    var found = emptyList<JsonObject>()

    /** What the files of every project give. */
    var files = emptyList<JsonObject>()

    /** Makes the reply to `mcp.signInStart` from the address it leads back to. */
    var signInPage: (redirect: String) -> JsonObject = { signIn(it) }

    val state = "s".repeat(43)

    fun signIn(
        redirect: String,
        confirm: Boolean = false,
        issuerExpected: Boolean? = null,
    ) = buildJsonObject {
        val back = redirect.replace(":", "%3A").replace("/", "%2F")
        put(
            "authorizationUrl",
            "$PAGE?response_type=code&client_id=phone&redirect_uri=$back&state=$state" +
                "&code_challenge=${"x".repeat(43)}&code_challenge_method=S256",
        )
        put("issuer", "https://login.example.com")
        put("tokenEndpoint", "https://login.example.com/token")
        put("confirmClientSecret", confirm)
        if (issuerExpected != null) put("issuerExpected", issuerExpected)
    }

    /** Adds a server as if it had been there from the start, and gives its id. */
    fun has(
        name: String,
        transport: JsonObject = remote(),
        enabled: Boolean = true,
        keysSet: Boolean = false,
        signedIn: Boolean = false,
    ): String {
        val server = Kept("m${kept.size}", name, enabled, transport, signedIn = signedIn)
        if (keysSet) server.keys += secrets(transport)
        kept += server
        return server.id
    }

    fun switch(server: String, scope: String, id: String, on: Boolean) {
        switches =
            switches +
                buildJsonObject {
                    put("server", server)
                    put("scope", scope)
                    put("id", id)
                    put("on", on)
                }
    }

    private fun secrets(transport: JsonObject) =
        (transport["secretHeaders"] ?: transport.getValue("secretEnv")).jsonArray.map {
            it.jsonPrimitive.content
        }

    private fun listed(server: Kept) = buildJsonObject {
        put("id", server.id)
        put("name", server.name)
        put("enabled", server.enabled)
        put("transport", listed(server.transport) { it in server.keys })
        put("createdAt", 1)
        put("updatedAt", server.updatedAt)
        put(
            "status",
            when {
                secrets(server.transport).any { it !in server.keys } -> "needs-secret"
                server.transport["auth"] == JsonPrimitive("oauth") && !server.signedIn ->
                    "needs-sign-in"
                else -> "ok"
            },
        )
    }

    fun entity() = buildJsonObject {
        put("id", "machine")
        put("seq", 1)
        put("kind", "mcp")
        put(
            "data",
            buildJsonObject {
                put("servers", JsonArray(kept.map(::listed)))
                put("switches", JsonArray(switches))
            },
        )
    }

    private fun one(id: String) =
        kept.find { it.id == id } ?: throw Refused("not_found", "No MCP server has this id.")

    private fun checkName(name: String, id: String? = null) {
        if (kept.any { it.name == name && it.id != id })
            throw Refused("conflict", "An MCP server already has this name.")
    }

    private fun insert(name: String, transport: JsonObject, enabled: Boolean): Kept {
        checkName(name)
        if (kept.size >= 50) throw Refused("limit_reached", "Full.")
        return Kept("m${++time}n", name, enabled, transport, time).also { kept += it }
    }

    private fun saved(server: Kept) = buildJsonObject { put("server", listed(server)) }

    private fun import(id: String) = buildJsonObject {
        put("id", id)
        val offer = found.find { it["id"] == JsonPrimitive(id) }
        if (offer == null) {
            put("error", "not_found")
            return@buildJsonObject
        }
        val listed = offer.getValue("transport").jsonObject
        val key = if (listed.text("kind") == "http") "secretHeaders" else "secretEnv"
        val names = listed.getValue(key).jsonArray.map { it.jsonObject.text("name") }
        try {
            val server = insert(offer.text("name"), listed.with(key to names(names)), false)
            server.keys += names
            put("server", listed(server))
        } catch (e: Refused) {
            put("error", e.code)
        }
    }

    /** Changes the servers as the call asks and gives the result. */
    internal fun answer(method: String, params: JsonObject): JsonObject {
        val empty = JsonObject(emptyMap())
        fun flag(key: String) = params[key]?.jsonPrimitive?.content?.toBooleanStrictOrNull()
        when (method) {
            "mcp.add" ->
                return saved(
                    insert(
                        params.text("name"),
                        params.getValue("transport").jsonObject,
                        flag("enabled") == true,
                    )
                )
            "mcp.update" -> {
                val server = one(params.text("id"))
                params["name"]?.let {
                    checkName(it.jsonPrimitive.content, server.id)
                    server.name = it.jsonPrimitive.content
                }
                flag("enabled")?.let { server.enabled = it }
                params["transport"]?.let {
                    server.transport = it.jsonObject
                    server.keys.retainAll(secrets(it.jsonObject).toSet())
                }
                server.updatedAt = ++time
                return saved(server)
            }
            "mcp.remove" -> kept.remove(one(params.text("id")))
            "mcp.setSecret" -> {
                val server = one(params.text("id"))
                if (params["value"] == JsonNull) server.keys -= params.text("name")
                else server.keys += params.text("name")
            }
            "mcp.setSwitch" -> {
                one(params.text("server"))
                val choice = params - "on"
                switches = switches.filter { it - "on" != choice }
                if (params["on"] != JsonNull) switches = switches + params
            }
            "mcp.scanImports" -> return buildJsonObject { put("found", JsonArray(found)) }
            "mcp.importServers" ->
                return buildJsonObject {
                    putJsonArray("servers") {
                        for (id in params.getValue("found").jsonArray) add(
                            import(id.jsonPrimitive.content)
                        )
                    }
                }
            "mcp.repoFiles" -> return buildJsonObject { put("files", JsonArray(files)) }
            "mcp.signInStart" -> return signInPage(params.text("redirect"))
            "mcp.signInFinish" -> one(params.text("server")).signedIn = true
            "mcp.signOut" -> one(params.text("server")).signedIn = false
            "mcp.signInCancel" -> {}
            else -> throw Refused("unknown_method", "Unknown method.")
        }
        return empty
    }
}
