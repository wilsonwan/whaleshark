package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AgentLaunchTest {
    @Test
    fun commandsAreLocalAndArgumentsRemainLiteral() {
        val args = listOf("", "  two words  ", "'quoted'", "\$HOME")
        for (command in listOf(null, "local build", "/opt/local build", "C:\\Tools\\agent.exe")) {
            val launch = AgentLaunch(command, args)
            val call = setLaunch("codex", launch)
            assertEquals(launch, SessionMethods.setLaunch.result(JsonObject(call.params - "agent")))
        }
        for (command in
            listOf(
                "",
                " ",
                ".",
                "..",
                "bin/agent",
                "D:agent",
                "//share/a",
                "\\\\host\\a",
            )) assertFalse(AgentLaunch(command, args).valid)
        assertTrue(AgentLaunch(null, List(64) { "a".repeat(4096) }).valid)
        assertFalse(AgentLaunch(null, List(65) { "" }).valid)
        assertFalse(AgentLaunch(null, listOf("a".repeat(4097))).valid)
        assertFalse(AgentLaunch(null, listOf("a\u200b")).valid)
        assertTrue(runCatching { getLaunch("custom") }.isFailure)
    }

    @Test
    fun changingAnAgentVariablePreservesUnknownFieldsAndSavedSecrets() {
        val raw =
            Json.parseToJsonElement(
                """{"codex":{"later":1,"env":[{"name":"KEY","secret":true},{"name":"ZONE","value":"east","extra":2}]}}"""
            )
        val original = readAgentPreferences(raw, "agentPreferences").getValue("codex")
        val rows = original.environment
        assertNull(rows.first().value)
        val next = original.withVariables(listOf(rows.first(), rows.last().copy(value = "west")))
        assertEquals(
            Json.parseToJsonElement(raw.toString().replace("east", "west")),
            agentPreferencesJson(mapOf("codex" to next)),
        )
        val secret = setAgentSecret("codex", "TOKEN", "made-up-value", "ZONE")
        assertEquals(JsonPrimitive("ZONE"), secret.params["replace"])
        assertFalse("made-up-value" in Request(1, secret.method.name, secret.params).toString())
        assertTrue(runCatching { setAgentSecret("codex", "TOKEN", "abc") }.isFailure)
        assertTrue(runCatching { setAgentSecret("codex", "TOKEN", "🐋".repeat(4097)) }.isFailure)
    }

    @Test
    fun onlyServiceDefinitionsGoToTheChooser() {
        val config =
            ProviderConfig(
                "studio",
                "https://example.org/v1",
                providerApiKinds.first(),
                listOf("one"),
            )
        for (api in providerApiKinds) {
            val call = addProvider("pi", config.copy(api = api))
            assertEquals(setOf("id", "baseUrl", "api", "models"), call.params.obj("provider").keys)
        }
        assertFalse(config.copy(api = "unknown").valid)
        assertFalse(config.copy(models = List(101) { "m$it" }).valid)
        assertFalse(config.copy(models = listOf("one", "one")).valid)
        for (url in
            listOf(
                "ftp://example.org",
                "https://key@example.org",
                "https://example.org/?key",
            )) assertFalse(config.copy(baseUrl = url).valid)
    }
}
