package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.FOLDER_CUSTOM_ICONS
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun FakeMachine.offerCustomIcons(enabled: Boolean = true) {
    features = if (enabled) features + FOLDER_CUSTOM_ICONS else features - FOLDER_CUSTOM_ICONS
}

class ProjectIconsTest : ShellFixture() {
    private fun png(): String {
        val bitmap = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888)
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        return Base64.getEncoder().encodeToString(out.toByteArray())
    }

    private suspend fun TestScope.list(prepare: FakeMachine.() -> Unit): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        tap("side-sheet-open")
        tap("manage-projects")
        settle()
        return fake
    }

    private fun TestScope.settle() {
        repeat(4) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
    }

    private fun TestScope.pauseAndResume() {
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
    }

    private fun FakeMachine.asked() = params("projects.icon")

    private fun mark(name: String) = compose.onNodeWithTag(name, useUnmergedTree = true)

    private fun changedMark(add: JsonObjectBuilder.() -> Unit) =
        FakeMachine.project().sessionData {
            put("icon", LETTER_ICON)
            putJsonObject("folderMark", add)
        }

    @Test
    fun anUpdateFromAnotherClientReplacesTheVisibleTileAndSurvivesReconnection() = runTest {
        val fake = list {
            offerCustomIcons()
            projectIcons()
            icons["p"] = Triple("v1", "image/png", png())
        }
        mark("project-image").assertExists()
        fake.change(
            changedMark {
                put("kind", "symbol")
                put("name", "rocket")
                put("color", 10)
            }
        )
        settle()
        mark("project-image").assertDoesNotExist()
        mark("project-symbol").assertExists()
        fake.change(
            changedMark {
                put("kind", "emoji")
                put("value", "👩🏾‍💻")
            }
        )
        settle()
        mark("project-symbol").assertDoesNotExist()
        mark("project-emoji").assertExists()
        fake.change(
            changedMark {
                put("kind", "initials")
                put("value", "D3")
                put("color", 17)
            }
        )
        settle()
        mark("project-emoji").assertDoesNotExist()
        mark("project-initials").assertExists()
        fake.drop()
        settle()
        fake.connect()
        settle()
        mark("project-initials").assertExists()
        assertEquals(1, fake.asked().size)
        fake.change(
            changedMark {
                put("kind", "symbol")
                put("name", "unavailable")
                put("color", 0)
            }
        )
        settle()
        mark("project-icon").assertExists()
        assertEquals(1, fake.asked().size)
        fake.change(FakeMachine.project())
        settle()
        mark("project-image").assertExists()
        assertEquals(2, fake.asked().size)
        assertNull(fake.asked().last()["version"])
    }

    @Test
    fun anEarlierPictureReplyCannotCoverALaterChoice() = runTest {
        lateinit var waiting: CompletableDeferred<Unit>
        val fake = list {
            features = features + PROJECT_CHOICES
            offerCustomIcons()
            projectIcons()
            icons["p"] = Triple("v1", "image/png", png())
            waiting = hold("projects.icon")
        }
        assertEquals(1, fake.asked().size)
        fake.change(
            changedMark {
                put("kind", "emoji")
                put("value", "🪴")
            }
        )
        settle()
        mark("project-emoji").assertExists()
        fake.icons.clear()
        fake.change(FakeMachine.project().sessionData { put("icon", "gone.png") })
        settle()
        assertEquals(2, fake.asked().size)
        waiting.complete(Unit)
        settle()
        mark("project-icon").assertExists()
        mark("project-image").assertDoesNotExist()
        fake.icons["p"] = Triple("v2", "image/png", png())
        testScheduler.advanceTimeBy(6.minutes)
        pauseAndResume()
        mark("project-image").assertExists()
    }

    @Test
    fun anOlderServerMustOfferTheChosenFileBeforeItCanReplaceTheLetter() = runTest {
        var restored = false
        val picture = png()
        val fake = list {
            features = features + PROJECT_CHOICES
            projectIcons()
            icons["p"] = Triple("v1", "image/png", picture)
            answers("projects.icons") {
                buildJsonObject {
                    putJsonArray("icons") {
                        addJsonObject {
                            put("path", if (restored) "web/logo.png" else "icon.png")
                            put("version", "v1")
                            put("type", "image/png")
                            put("data", picture)
                        }
                    }
                }
            }
        }
        fake.change(FakeMachine.project().sessionData { put("icon", "web/logo.png") })
        settle()
        mark("project-icon").assertExists()
        mark("project-image").assertDoesNotExist()
        assertEquals(1, fake.params("projects.icons").size)
        restored = true
        testScheduler.advanceTimeBy(6.minutes)
        pauseAndResume()
        mark("project-image").assertExists()
        assertEquals(2, fake.params("projects.icons").size)
        assertEquals(1, fake.asked().size)
    }

    @Test
    fun theProjectsIconStandsInTheRowAndIsAskedAgainOnlyWhenOld() = runTest {
        val fake = list {
            projectIcons()
            icons["p"] = Triple("v1", "image/png", png())
        }
        compose.waitUntil(10000) {
            compose
                .onAllNodesWithTag("project-image", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        mark("project-icon").assertDoesNotExist()
        val first = fake.asked().single()
        assertEquals("p", first.getValue("project").jsonPrimitive.content)
        assertNull(first["version"])
        pauseAndResume()
        assertEquals(1, fake.asked().size)
        testScheduler.advanceTimeBy(6.minutes)
        pauseAndResume()
        assertEquals("v1", fake.asked().last().getValue("version").jsonPrimitive.content)
        mark("project-image").assertExists()
        fake.icons.remove("p")
        testScheduler.advanceTimeBy(6.minutes)
        pauseAndResume()
        mark("project-icon").assertExists()
        mark("project-image").assertDoesNotExist()
    }

    @Test
    fun anOlderServerOrAnUnknownTypeKeepsTheLetter() = runTest {
        val older = list { icons["p"] = Triple("v1", "image/png", png()) }
        mark("project-icon").assertExists()
        assertTrue(older.asked().isEmpty())
    }

    @Test
    fun anImageThatIsNotAnIconKeepsTheLetter() = runTest {
        val fake = list {
            projectIcons()
            icons["p"] =
                Triple("v1", "image/png", Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3)))
        }
        assertEquals(1, fake.asked().size)
        mark("project-icon").assertExists()
    }
}
