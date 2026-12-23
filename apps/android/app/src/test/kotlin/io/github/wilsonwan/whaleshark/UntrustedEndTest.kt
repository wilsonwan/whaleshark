package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val WHY = "Trusting this folder lets an agent"

private val untrustedEnd = buildJsonObject {
    put("kind", "turn-end")
    put("id", "end")
    put("seq", 3)
    put("rev", 3)
    put("time", 2)
    put("outcome", "failed")
    put("error", "The project is not trusted.")
    put("untrusted", true)
}

private val refusedTrust = buildJsonObject {
    put("kind", "request")
    put("id", "asked")
    put("seq", 2)
    put("rev", 2)
    put("time", 2)
    put("request", "r")
    putJsonObject("details") {
        put("kind", "trust")
        put("folder", "/demo")
        put("why", "$WHY do more.")
    }
    put("outcome", "answered")
    put("trusted", false)
}

class UntrustedEndTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private suspend fun TestScope.failed(): FakeMachine {
        val fake =
            open(
                3,
                {
                    when (it) {
                        1 -> row(1)
                        2 -> refusedTrust
                        else -> untrustedEnd
                    }
                },
            )
        fake.change(FakeMachine.project(trust = "untrusted"))
        settle()
        return fake
    }

    @Test
    fun trustingGoesFirstAndTheMessageIsSentAgainAsItWas() = runTest {
        val fake = failed()
        compose.onNodeWithText("/demo").assertExists()
        compose.onNodeWithText(WHY, substring = true).assertExists()
        assertTrue(fake.params("projects.setTrust").isEmpty())
        tag("trust-send-again").assertTextEquals("Trust and send again").performClick()
        settle()
        assertEquals(
            listOf("projects.setTrust", "sessions.send"),
            fake.calls
                .map { it.method }
                .filter { it in setOf("projects.setTrust", "sessions.send") },
        )
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("trust", ProjectTrust.TRUSTED.wire)
            },
            fake.params("projects.setTrust").single(),
        )
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("text", "message 1")
                put("again", true)
            },
            fake.params("sessions.send").single(),
        )
    }

    @Test
    fun aRefusedTrustSendsNothingAndATrustedProjectOnlySendsAgain() = runTest {
        val fake = failed()
        fake.failNext("projects.setTrust", "later", "Not now.")
        tag("trust-send-again").performClick()
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        assertEquals("Not now.", sessions.composer?.failure)
        fake.change(FakeMachine.project(trust = "trusted"))
        settle()
        tag("trust-send-again").assertDoesNotExist()
        compose.onNodeWithText(WHY, substring = true).assertDoesNotExist()
        tag("send-again").assertTextEquals("Send again").performClick()
        settle()
        assertEquals(1, fake.params("projects.setTrust").size)
        assertEquals(1, fake.params("sessions.send").size)
    }

    @Test
    fun theSheetOfARefusedTrustOffersToTrustAfterAll() = runTest {
        val fake = failed()
        tag("record").performClick()
        settle()
        tag("trust-later").assertTextEquals("Trust").performClick()
        settle()
        assertEquals(1, fake.params("projects.setTrust").size)
        assertTrue(fake.params("sessions.send").isEmpty())
        fake.change(FakeMachine.project(trust = "trusted"))
        settle()
        tag("trust-later").assertDoesNotExist()
        compose.onNodeWithText("This project is trusted now.").assertExists()
    }
}
