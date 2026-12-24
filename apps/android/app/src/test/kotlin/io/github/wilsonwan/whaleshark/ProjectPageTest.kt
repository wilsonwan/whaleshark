package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SAME = "github.com/acme/atlas"

class ProjectPageTest : ComputersFixture() {
    private fun atlas(id: String, start: JsonObjectBuilder.() -> Unit = {}) =
        FakeMachine.project(id, "Atlas", "/code/$id", sharedKey = SAME, address = "https://$SAME")
            .sessionData(start)

    private fun JsonObjectBuilder.startsWith(agent: String, model: String) =
        putJsonObject("startAgent") {
            put("agent", agent)
            put("model", model)
            put("thinkingLevel", JsonNull)
            put("fast", false)
        }

    private var worktree = false

    private suspend fun TestScope.shown(
        vararg projects: Pair<String, List<JsonObject>>,
        prepare: FakeMachine.() -> Unit = {},
    ): Map<String, FakeMachine> {
        val all =
            computers(*projects) {
                features = features + PROJECT_CHOICES
                agents = catalogue(capable("one", "models"), capable("two", "models"))
                models["one"] = fullList
                models["two"] = fullList
                answers("worktrees.bases") { bases() }
                answers("projects.setWorktreeSettings") {
                    worktree = it.getValue("worktreeByDefault").jsonPrimitive.boolean
                    buildJsonObject {}
                }
                prepare()
            }
        openSettings("projects")
        press("project-row-a")
        return all
    }

    private fun bases() = buildJsonObject {
        putJsonObject("current") {
            put("branch", "main")
            put("commit", "4f2a9c1")
        }
        putJsonArray("local") {}
        putJsonArray("remote") {}
        putJsonObject("default") { put("kind", "current") }
        put("truncated", false)
        put("omitted", 0)
        putJsonObject("defaults") {
            put("copyIgnored", JsonArray(emptyList()))
            put("worktreeByDefault", worktree)
            put("defaultBase", JsonNull)
        }
    }

    private fun scrollTo(name: String) =
        tag("project-rows").performScrollToNode(hasTestTag(name)).let { tag(name) }

    private fun TestScope.open(name: String) {
        scrollTo(name)
        press(name)
    }

    private fun FakeMachine.chosen() = params("projects.setChoices")

    @Test
    fun thePageSaysHowSessionsStartAndChangesIt() = runTest {
        val all = shown("laptop" to listOf(atlas("a"), FakeMachine.settings()))
        val laptop = all.getValue("laptop")
        scrollTo("project-permissions").assertTextContains("Ask for everything")
        scrollTo("project-place").assertTextContains("The project folder")
        scrollTo("project-trust").assertTextContains("Ask first")
        assertControls()
        open("project-agent")
        tag("preset-automatic").assertIsSelected()
        press("all-models")
        press("agent-two")
        press("model-id-b")
        val agent = laptop.chosen().single().getValue("startAgent").jsonObject
        assertEquals(JsonPrimitive("two"), agent["agent"])
        assertEquals(JsonPrimitive("b"), agent["model"])
        scrollTo("project-agent").assertTextContains("Agent two · Name b", substring = true)
        open("project-permissions")
        tag("project-mode-default").assertIsSelected()
        press("project-mode-full-access")
        assertEquals(JsonPrimitive("full-access"), laptop.chosen().last()["startMode"])
        scrollTo("project-permissions").assertTextContains("Full access")
        open("project-permissions")
        press("project-mode-default")
        assertEquals(JsonNull, laptop.chosen().last()["startMode"])
        open("project-place")
        press("start-in-worktree")
        scrollTo("project-place").assertTextContains("A new worktree")
    }

    @Test
    fun theAgentGoesToEveryComputerAndPermissionsStayOnTheirOwn() = runTest {
        val all =
            shown(
                "laptop" to listOf(atlas("a"), FakeMachine.settings()),
                "office" to listOf(atlas("b"), FakeMachine.settings()),
            )
        tag("project-permissions").assertDoesNotExist()
        tag("project-trust").assertDoesNotExist()
        open("project-agent")
        press("all-models")
        press("model-id-b")
        for ((id, fake) in listOf("a" to "laptop", "b" to "office")) {
            val sent = all.getValue(fake).chosen().single()
            assertEquals(JsonPrimitive(id), sent["project"])
            assertEquals(JsonPrimitive("b"), sent.getValue("startAgent").jsonObject["model"])
        }
        open("project-on-office")
        press("project-mode-full-access")
        assertEquals(
            JsonPrimitive("full-access"),
            all.getValue("office").chosen().last()["startMode"],
        )
        assertEquals(1, all.getValue("laptop").chosen().size)
    }

    @Test
    fun aComputerWithoutTheChosenModelIsNamed() = runTest {
        val start: JsonObjectBuilder.() -> Unit = { startsWith("one", "b") }
        val all =
            shown(
                "laptop" to listOf(atlas("a", start), FakeMachine.settings()),
                "office" to listOf(atlas("b", start), FakeMachine.settings()),
            )
        val hint = "office does not have it and starts with its default"
        scrollTo("project-agent")
        compose.onNodeWithText(hint).assertDoesNotExist()
        val office = all.getValue("office")
        office.drop()
        office.models["one"] = listing(model("a", default = true))
        office.connect()
        settle()
        scrollTo("project-agent")
        compose.onNodeWithText(hint, useUnmergedTree = true).assertExists()
    }

    @Test
    fun itsSessionsOfAllComputersAreListedAndOpen() = runTest {
        val many = (1..12).map { FakeMachine.session("s$it", "a") }
        shown(
            "laptop" to
                listOf(atlas("a"), FakeMachine.project("n", "notes", "/n")) +
                    many +
                    FakeMachine.session("other", "n"),
            "office" to listOf(atlas("b"), FakeMachine.session("far", "b")),
        )
        open("all-project-sessions")
        tag("all-project-sessions").assertDoesNotExist()
        for (id in listOf("s1", "s12", "far")) scrollTo("session-$id").assertExists()
        tag("session-other").assertDoesNotExist()
        val spoken = tag("session-far").fetchSemanticsNode().config.toString()
        assertTrue("on office" in spoken && "Atlas" !in spoken)
        open("session-far")
        tag("project-page").assertDoesNotExist()
        tag("message").assertExists()
    }

    @Test
    fun aNewSessionStartsInTheProject() = runTest {
        shown("laptop" to listOf(FakeMachine.project("z", "zoo", "/z"), atlas("a")))
        press("new-session-here")
        tag("project-page").assertDoesNotExist()
        tag("message").assertExists()
        tag("new-project").assertTextContains("Atlas", substring = true)
    }

    @Test
    fun anOlderServerOnlyShowsWhatItCanDo() = runTest {
        computers("laptop" to listOf(atlas("a"), FakeMachine.settings()))
        openSettings("projects")
        press("project-row-a")
        scrollTo("project-trust").assertExists()
        for (name in listOf("project-agent", "project-permissions", "project-place")) tag(name)
            .assertDoesNotExist()
        press("menu-Atlas")
        tag("change-icon").assertDoesNotExist()
    }

    @Test
    fun theIconIsOneOfItsPicturesOrTheLetter() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a")), "office" to listOf(atlas("b"))) {
                answers("projects.icons") {
                    buildJsonObject {
                        putJsonArray("icons") {
                            addJsonObject {
                                put("path", "public/logo.png")
                                put("type", "image/png")
                                put("data", png())
                            }
                        }
                    }
                }
            }
        fromMenu("Atlas", "change-icon")
        compose.waitUntil(10000) {
            settle()
            compose.onAllNodesWithTag("icon-public/logo.png").fetchSemanticsNodes().isNotEmpty()
        }
        tag("icon-$LETTER_ICON").assertContentDescriptionEquals("The letter A")
        tag("icon-public/logo.png").assertIsSelected()
        press("icon-$LETTER_ICON")
        for (fake in all.values) assertEquals(
            JsonPrimitive(LETTER_ICON),
            fake.chosen().single()["icon"],
        )
    }

    @Test
    fun theDetailsOfASessionLeadToItsProjectAndBack() = runTest {
        computers("laptop" to listOf(atlas("a"), FakeMachine.session("s", "a")))
        more("s")
        press("menu-Details")
        compose.onNode(hasText("Atlas") and hasClickAction()).performClick()
        settle()
        tag("project-page").assertExists()
        press("back")
        tag("project-page").assertDoesNotExist()
        tag("projects").assertDoesNotExist()
        assertTrue(compose.onAllNodesWithTag("session-s").fetchSemanticsNodes().isNotEmpty())
    }

    private fun png(): String {
        val out = ByteArrayOutputStream()
        Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888)
            .compress(Bitmap.CompressFormat.PNG, 100, out)
        return Base64.getEncoder().encodeToString(out.toByteArray())
    }
}
