package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ForgeSignInTest {
    private val events = ExportedExamples.table("events").objects(SIGN_IN_CHANGED)

    private fun change(vararg fields: Pair<String, String>) =
        events
            .first()
            .with("change", JsonObject(fields.toMap().mapValues { JsonPrimitive(it.value) }))

    private fun waiting(code: String = "1A2B-3C4D", link: String = "https://github.com/login") =
        change("state" to "waiting", "code" to code, "link" to link)

    @Test
    fun everyChangeOfTheServerIsRead() {
        val server = FakeServer().apply { accept() }
        val seen = mutableListOf<KnownEvent>()
        server.connection.addEventListener { seen.add(it) }
        for (event in events) server.receive(
            encodeMessage(Event(SIGN_IN_CHANGED, event.with("later", "field")))
        )
        val changes = seen.map { (it as KnownEvent.GitHubSignIn).event }
        assertEquals(events.map { it.str("run") }, changes.map { it.run })
        for ((raw, read) in events.map { it.obj("change") }.zip(changes.map { it.change })) {
            val expected =
                when (raw.str("state")) {
                    "getting-tool" ->
                        SignInChange.GettingTool(raw.getValue("percent").jsonPrimitive.int)
                    "waiting" -> SignInChange.Waiting(raw.str("code"), raw.str("link"))
                    "signed-in" ->
                        SignInChange.SignedIn(
                            raw.str("login"),
                            GitSetUp.entries.single { it.wire == raw.str("git") },
                        )
                    "failed" -> SignInChange.Failed(raw.str("message"))
                    "stopped" -> SignInChange.Stopped
                    else -> SignInChange.TimedOut
                }
            assertEquals(expected, read)
        }
    }

    @Test
    fun onlyALinkOnGitHubAndACodeOfItsFormAreTaken() {
        readSignInEvent(waiting())
        for (link in
            listOf(
                "http://github.com/login",
                "https://github.com.example.test/login",
                "https://github.com@example.test/login",
                "https://gist.github.com/login",
                "https://github.com/login?next=x",
                "https://github.com/login\n",
                "intent://github.com/login",
            )) assertThrows(link, JsonReadException::class.java) {
            readSignInEvent(waiting(link = link))
        }
        for (code in listOf("1a2b-3c4d", "1A2B3C4D", "1A2B-3C4D-5E6F", "")) assertThrows(
            code,
            JsonReadException::class.java,
        ) {
            readSignInEvent(waiting(code = code))
        }
    }

    @Test
    fun aDownloadIsNeverMoreThanWhole() {
        val change = buildJsonObject {
            put("state", "getting-tool")
            put("percent", 101)
        }
        assertThrows(JsonReadException::class.java) {
            readSignInEvent(events.first().with("change", change))
        }
    }
}
