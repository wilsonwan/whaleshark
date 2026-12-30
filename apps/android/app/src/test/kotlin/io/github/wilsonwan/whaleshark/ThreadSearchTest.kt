package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

private const val SHOP = "shop"

class ThreadNamesTest {
    private fun part(id: String, title: String, state: PartState = PartState.WORKING) =
        MissionPart(id, title, state, "Note of a window", "s-$id", emptyList(), 1)

    private fun ask(id: String, part: String?, look: Boolean = false) =
        MissionAsk(id, look, !look, "Which window?", emptyList(), part, null, null, 1)

    private fun works(part: String?, state: SessionState = SessionState.IDLE) =
        session(state, 1, "permission".takeIf { state == SessionState.NEEDS_YOU })
            .copy(mission = SessionMission(SHOP, part))

    private fun sections(
        parts: List<MissionPart>,
        asks: List<MissionAsk> = emptyList(),
        vararg sessions: Pair<String, EntityData>,
    ): List<ThreadSection> {
        val agent = MissionAgent("fake")
        val plan = MissionPlan("Shop", "", "Sell kites", listOf("p"), agent, agent)
        val shop = Mission(SHOP, plan, null, "chat", 0, 1, 1, null)
        val detail = MissionDetail(shop, parts, emptyList(), asks, emptyList())
        return missionThreads(detail, snapshot(SHOP to mission(), *sessions)).sections()
    }

    private fun List<ThreadSection>.keys() = associate { section ->
        section.group to section.rows.flatMap { row -> row.items.map { it.key } }
    }

    @Test
    fun caseAccentsAndOuterSpacesMakeNoDifference() {
        val all = sections(listOf(part("menu", "Café menu"), part("cart", "The cart")))
        for (words in listOf("cafe", "  CAFÉ ", "é M")) assertEquals(
            listOf("thread-menu"),
            all.named(words).keys().values.single(),
        )
        assertSame(all, all.named("  "))
        assertEquals(emptyList<ThreadSection>(), all.named("cafe  menu"))
    }

    @Test
    fun aHitStaysInItsGroupAlsoWhenThatIsFolded() {
        val parts =
            listOf(
                part("new", "New window"),
                part("old", "Old window", PartState.DONE),
                part("door", "Old door", PartState.DONE),
                part("gone", "Window of last year"),
            )
        val sessions = listOf("new", "old", "door").map { "s-$it" to works(it) }
        val found = sections(parts, emptyList(), *sessions.toTypedArray()).named("window")
        assertEquals(
            mapOf(
                ThreadGroup.IDLE to listOf("thread-new"),
                ThreadGroup.RESOLVED to listOf("thread-old"),
                ThreadGroup.ARCHIVED to listOf("thread-gone"),
            ),
            found.keys(),
        )
        assertEquals(listOf(1, 1, 1), found.map { it.rows.size })
    }

    @Test
    fun whatIsAskedStaysWithItsThreadAndTheRestIsLeftOut() {
        val all =
            sections(
                listOf(part("pay", "The payment page"), part("cart", "The cart", PartState.DONE)),
                listOf(ask("which", "pay"), ask("seen", "cart", look = true), ask("any", null)),
                "s-pay" to works("pay", SessionState.NEEDS_YOU),
                "s-cart" to works("cart"),
                "chat" to works(null, SessionState.NEEDS_YOU),
                "stray" to works("no part", SessionState.NEEDS_YOU),
            )
        assertEquals(
            mapOf(ThreadGroup.WAITING to listOf("thread-pay", "request-s-pay", "ask-which")),
            all.named("payment").keys(),
        )
        assertEquals(
            mapOf(
                ThreadGroup.REVIEW to listOf("ask-seen"),
                ThreadGroup.RESOLVED to listOf("thread-cart"),
            ),
            all.named("cart").keys(),
        )
        assertEquals(emptyMap<ThreadGroup, List<String>>(), all.named("window").keys())
    }
}

@Config(qualifiers = "w400dp-h900dp")
class ThreadSearchTest : ProjectChatFixture() {
    private val resolved = "threads-${ThreadGroup.RESOLVED}"

    private fun row(name: String) = "thread-${id(name)}"

    private suspend fun TestScope.openOverview(
        prepare: suspend FakeMachine.() -> Unit = { shop() }
    ) {
        open(
            threads =
                listOf(
                    thread("cart", cart.second, "resolved", "one"),
                    thread("pay", pay.second, "idle", "two"),
                    thread("mail", mail.second, "suggested"),
                ),
            prepare = prepare,
        )
        openChat()
        go("project-overview")
    }

    private fun TestScope.type(words: String) {
        tag("threads-search").performTextReplacement(words)
        settle()
    }

    private fun TestScope.goBack() {
        systemBack()
        settle()
    }

    private fun shown(name: String) = tag(name).assertIsDisplayed()

    @Test
    fun aResolvedThreadIsFoundAndTheSearchIsStillThereAfterIt() = runTest {
        openOverview()
        gone(row("cart"))
        go("threads-search-open")
        tag("threads-search").assertIsFocused()
        shown("overview-THREADS")
        type(" CART ")
        shown(row("cart"))
        shown(resolved).assertTextEquals("Resolved · 1").assertHasNoClickAction()
        for (name in listOf(row("pay"), row("mail"), "overview-THREADS")) gone(name)

        go(row("cart"))
        gone("overview")
        goBack()
        tag("threads-search").assertTextEquals(" CART ").assertIsNotFocused()
        shown(row("cart"))

        goBack()
        gone("threads-search")
        shown("overview-THREADS")
        shown(row("pay"))
        shown(resolved).assert(hasStateDescription("Collapsed"))
        gone(row("cart"))
        goBack()
        gone("overview")
    }

    @Test
    fun wordsInNoNameSaySoAndAnEmptyFieldShowsAll() = runTest {
        openOverview()
        go("threads-search-open")
        type("zebra")
        val nothing = hasText("No thread has “zebra” in its name.")
        val said =
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        compose.onNode(nothing).assertIsDisplayed()
        compose.onNode(said and hasAnyDescendant(nothing)).assertExists()
        gone(row("pay"))
        type("")
        compose.onNode(nothing).assertDoesNotExist()
        shown(row("pay"))
        shown(resolved).assert(hasStateDescription("Collapsed"))
        type("the")
        go("threads-search-close")
        gone("threads-search")
        shown("overview-THREADS")
        gone(row("cart"))
    }

    @Test
    fun onlyTheTabWithThreadsHasTheSearch() = runTest {
        openOverview()
        go("overview-DECISIONS")
        gone("threads-search-open")
        go("overview-THREADS", "threads-search-open", "overview-DECISIONS")
        gone("threads-search")
        go("overview-THREADS")
        shown("threads-search-open")
    }

    @Test
    fun aProjectWithoutThreadsHasNoSearch() = runTest {
        open(threads = emptyList()) { shop(parts = emptyList()) }
        openChat()
        go("project-overview")
        shown("overview-THREADS")
        gone("threads-search-open")
    }

    @Test
    fun theHitsBeginAtTheTopWhateverWasShownBefore() = runTest {
        val parts = (10..49).map { part("d$it", "Part $it", "working", session = "two") }
        openOverview { shop(parts = parts) }
        val list = tag("overview-list")
        list.performScrollToNode(hasTestTag(row("d45")))
        gone("overview-THREADS")
        go("threads-search-open")
        shown(row("d45"))
        val top = top("overview-list")
        for (words in listOf("4", "49", "4", "part")) {
            type(words)
            val heading = shown("threads-${ThreadGroup.IDLE}").fetchSemanticsNode().boundsInRoot
            assertTrue("$words: $heading below $top", heading.top - top < heading.height)
        }
        list.performScrollToNode(hasTestTag(row("d45")))
        go("threads-search-close")
        shown("overview-THREADS")
    }
}

@Config(qualifiers = "w400dp-h900dp")
class ThreadSearchBesideFilesTest : LibraryFixture() {
    @Test
    fun threadsAndFilesHaveTheirOwnSearch() = runTest {
        open()
        overview()
        tag("search-files").assertDoesNotExist()
        go("threads-search-open")
        tag("threads-search").performTextReplacement("logo")
        settle()
        tag("thread-${id("logo")}").assertIsDisplayed()
        go("threads-search-close", "overview-FILES")
        tag("threads-search-open").assertDoesNotExist()
        go("search-files")
        tag("files-search").assertExists()
        tag("threads-search").assertDoesNotExist()
        go("overview-THREADS")
        tag("threads-search-open").assertExists()
        tag("files-search").assertDoesNotExist()
    }
}
