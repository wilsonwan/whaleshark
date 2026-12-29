package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AgentSetupTest {
    private val events = ExportedExamples.table("events")
    private val changed = events.objects("agents.setupChanged")
    private val active = changed.first().obj("run")
    private val done = changed.last().obj("run")
    private val output = events.objects("agents.setupOutput").first()

    private fun bad(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    private fun runs(vararg entries: JsonObject) =
        SessionMethods.setupRuns.result(
            buildJsonObject { put("runs", JsonArray(entries.toList())) }
        )

    @Test
    fun knownEventsAreValidatedAndUnknownNamesAreIgnored() {
        val server = FakeServer().apply { accept() }
        val seen = mutableListOf<KnownEvent>()
        server.connection.addEventListener { seen.add(it) }
        server.receive(encodeMessage(Event("agents.future", output)))
        assertTrue(seen.isEmpty())
        for (event in changed) {
            server.receive(encodeMessage(Event("agents.setupChanged", event.with("future", "ok"))))
            assertEquals(KnownEvent.SetupChanged(readSetupChange(event)), seen.removeFirst())
        }
        for (event in events.objects("agents.setupOutput")) {
            server.receive(encodeMessage(Event("agents.setupOutput", event.with("future", "ok"))))
            val value = (seen.removeFirst() as KnownEvent.SetupOutput).output
            assertEquals(event.str("text"), value.text)
            assertEquals(event.str("run"), value.run)
            assertEquals(event["link"]?.jsonPrimitive?.content, value.link)
            assertEquals("replace" in event, value.replace)
        }
        for (event in events.objects("agents.modelsChanged")) {
            server.receive(encodeMessage(Event("agents.modelsChanged", event.with("future", "ok"))))
            assertEquals(KnownEvent.ModelsChanged(event.str("agent")), seen.removeFirst())
        }
        assertEventLeftOut(
            "agents.modelsChanged",
            buildJsonObject { put("agent", "Not an id") },
        )
        assertEventLeftOut("agents.setupOutput", output.with("replace", JsonPrimitive(false)))
    }

    @Test
    fun theStepsOfASignInAreRead() {
        val steps = events.objects("agents.setupStep")
        assertEquals(
            listOf(
                SetupStep(0),
                SetupStep(1, code = "ABCD-1234"),
                SetupStep(
                    2,
                    ask = SetupAsk.Line("Paste the code", secret = true, optional = false),
                ),
                SetupStep(
                    3,
                    ask = SetupAsk.Choice("Select login method", listOf("Account", "API key")),
                ),
                SetupStep(
                    4,
                    ask = SetupAsk.Line("Domain, or blank", secret = false, optional = true),
                ),
                SetupStep(5, ask = SetupAsk.Unknown),
                SetupStep(6, problem = "That code was not accepted."),
            ),
            steps.map { readSetupStep(it).step },
        )
        val choice = steps.single { it["ask"]?.jsonObject?.str("kind") == "choice" }
        fun asked(ask: JsonObject) = readSetupStep(choice.with("ask", ask))
        assertEquals(SetupAsk.Unknown, asked(choice.obj("ask").with("kind", "later")).step.ask)
        bad { asked(choice.obj("ask").with("options", JsonArray(listOf(JsonPrimitive("one"))))) }
        bad { asked(choice.obj("ask").with("question", "x".repeat(301))) }
    }

    @Test
    fun boundsAndConsistency() {
        val history = "🐋".repeat(65536)
        val installs = active.with("text", history)
        val sign = active.with("action", "signIn")
        val largest = listOf(installs) + List(3) { sign } + List(8) { done }
        assertEquals(history, runs(*largest.toTypedArray()).first().text)
        assertEquals(12, runs(*largest.toTypedArray()).size)
        bad { runs(installs.with("text", history + "x")) }
        bad { runs(active, active) }
        bad { runs(*Array(5) { sign }) }
        bad { runs(*Array(9) { done }) }
        bad { runs(sign.with("text", "")) }
        bad { runs(done.with("text", "")) }
        val log = "🐋".repeat(8192)
        val failed = done.with("action", "install").with("state", "failed").with("log", log)
        assertEquals(log, runs(failed).single().log)
        bad { runs(failed.with("log", log + "x")) }
        bad { runs(failed.with("action", "signIn")) }
        bad { runs(active.with("log", "")) }
        bad { runs(active.with("action", "login")) }
        bad { runs(active.with("id", "123")) }
        bad { runs(active.with("agent", "1")) }
        bad { runs(active.with("agent", "a".repeat(65))) }
        bad { runs(active.with("started", JsonPrimitive(-1))) }
        bad { runs(done.with("ended", JsonPrimitive(MAX_SAFE_INTEGER + 1))) }
        bad { runs(done.with("exitCode", JsonPrimitive(1.2))) }
        for (field in listOf("ended", "check", "exitCode")) bad {
            runs(active.with(field, done.getValue(field)))
        }
        for (field in listOf("ended", "check")) bad { runs(done.with(field, JsonNull)) }
        for (state in SetupState.entries.filter { it != SetupState.RUNNING }) {
            for (check in AgentState.entries) {
                val result =
                    runs(
                            done
                                .with("state", state.name.lowercase().replace('_', '-'))
                                .with("check", check.wire)
                        )
                        .single()
                assertEquals(state, result.state)
                assertEquals(check, result.check)
            }
        }
        val later =
            runs(done.with("state", "future").with("check", "later").with("exitCode", JsonNull))
                .single()
        assertFalse(later.running)
        assertEquals(SetupState.UNKNOWN, later.state)
        assertEquals(AgentState.UNKNOWN, later.check)
        val limit = history.take(32768)
        assertEquals(limit, readSetupOutput(output.with("text", limit)).text)
        bad { readSetupOutput(output.with("text", limit + "x")) }
        bad { readSetupOutput(output.with("run", "bad")) }
    }

    @Test
    fun commandsLinksProvidersAndLines() {
        val agent =
            ExportedExamples.table("methods")
                .obj("agents.list")
                .objects("result")
                .flatMap { it.getValue("agents").jsonArray.map { row -> row.jsonObject } }
                .first { "setup" in it }
        val offer = agent.obj("setup")
        fun install(key: String, value: String) =
            readAgentSetup(offer.with("install", offer.obj("install").with(key, value)), "setup")
        val command = "🐋".repeat(500)
        assertEquals(command, install("command", command).install?.command)
        for (text in
            listOf("", command + "x", "\u0000", "a\tb", "\u007f", "x\u2028", "\u2029")) bad {
            install("command", text)
        }
        assertNull(readAgentSetup(offer, "setup").install?.preparation)
        val words = "🐋".repeat(300)
        assertEquals(words, install("preparation", words).install?.preparation)
        for (text in listOf("", words + "x")) bad { install("preparation", text) }
        val prefix = "https://example.test/?q="
        val docs = prefix + "x".repeat(300 - prefix.length)
        assertEquals(docs, install("docs", docs).install?.docs)
        bad { install("docs", docs + "x") }
        val link = prefix + "🐋".repeat(2048 - prefix.length)
        assertEquals(link, readSetupOutput(output.with("link", link)).link)
        for (url in
            listOf(
                link + "x",
                "http://test",
                "https:///path",
                "https://",
                "https://test:65536",
                "https://a\\b",
                "https://a b",
                "https://a'",
                "https://?x",
            )) bad { readSetupOutput(output.with("link", url)) }
        val id = active.str("id")
        val line = "🐋".repeat(4096)
        assertEquals(line, setupInput(id, line).params.str("text"))
        for (text in
            listOf(
                "",
                line + "x",
                "\u001b[A",
                "\t",
                "\u007f",
                "x\n",
                "x\r",
                "a\u0085",
                "a\u2028",
                "a\u2029",
            )) assertThrows(IllegalArgumentException::class.java) {
            setupInput(id, text)
        }
        for (provider in listOf("", "-x", ".a", "_a", "a b", "a".repeat(65), "é")) assertFalse(
            validProvider(provider)
        )
        assertTrue(validProvider("0._-" + "A".repeat(60)))
        assertTrue(setupStart("pi", SetupAction.SIGN_IN, "studio", true).params.flag("apiKey"))
        assertFalse("apiKey" in setupStart("pi", SetupAction.SIGN_IN, "studio").params)
        assertThrows(IllegalArgumentException::class.java) {
            setupStart("fake", SetupAction.SIGN_IN, null, true)
        }
        assertThrows(IllegalArgumentException::class.java) {
            setupStart("fake", SetupAction.INSTALL, "x")
        }
        assertThrows(IllegalArgumentException::class.java) { setupStop("bad") }
        assertThrows(IllegalArgumentException::class.java) {
            setupStart("a".repeat(65), SetupAction.SIGN_IN, null)
        }
        assertFalse("provider" in setupStart("a".repeat(64), SetupAction.SIGN_IN, null).params)
    }

    @Test
    fun exportedSetupAddressesMatchTheWireAndBrowserChecks() {
        for (example in ExportedExamples.root.objects("setupLinks")) {
            val address = example.str("address")
            assertEquals(address, example.flag("valid"), validSetupAddress(address))
            if (example.flag("valid"))
                assertEquals(address, readSetupOutput(output.with("link", address)).link)
            else bad { readSetupOutput(output.with("link", address)) }
        }
    }

    @Test
    fun escapedSurrogatesUseTextEncoderByteLimits() {
        fun escaped(n: Int) =
            Json.parseToJsonElement("\"" + "\\ud800".repeat(n) + "\"").jsonPrimitive.content
        val event = escaped(21845) + "x"
        assertEquals(event, readSetupOutput(output.with("text", event)).text)
        bad { readSetupOutput(output.with("text", escaped(21846))) }
        for (unit in listOf('\uD800', '\uDC00')) {
            val history = unit.toString().repeat(87381)
            assertEquals(history + "x", runs(active.with("text", history + "x")).single().text)
            bad { runs(active.with("text", history + unit)) }
        }
    }
}
