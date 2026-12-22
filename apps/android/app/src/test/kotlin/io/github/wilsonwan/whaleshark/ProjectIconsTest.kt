package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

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
