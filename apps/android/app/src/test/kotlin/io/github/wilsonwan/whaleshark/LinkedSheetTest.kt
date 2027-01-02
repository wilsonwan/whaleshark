package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.GITHUB_SIGN_IN
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.checks
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.issue
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.layer
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.pull
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.stack
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@Config(qualifiers = "w411dp-h960dp")
class LinkedSheetTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private val linked
        get() = fake.links.getValue("s1")

    private suspend fun TestScope.start(
        links: ScriptedLinks?,
        timeline: List<JsonObject> = emptyList(),
        features: List<String> = emptyList(),
        first: () -> Unit = {},
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                timelines = mapOf("s1" to timeline),
            )
        links?.let { fake.sessionLinks(it, "s1") }
        fake.features += features
        val own = JsonObject(ScriptedLinks.repository - "host")
        val reading = JsonObject(fake.forge.example("pullRequests.get") + ("repository" to own))
        fake.forge.enqueue("pullRequests.get", *Array(5) { reading })
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        first()
        tap("session-s1")
        flush()
    }

    private fun TestScope.press(tag: String) {
        tap(tag)
        flush()
    }

    private suspend fun TestScope.sheet(links: ScriptedLinks) {
        start(links)
        press("session-links")
        awaitTag("add-link")
        flush()
    }

    private fun TestScope.menu(number: Int, entry: String) {
        press("menu-link-shop-web-$number")
        press(entry)
    }

    private fun description(tag: String) =
        tag(tag).fetchSemanticsNode().config[SemanticsProperties.ContentDescription].joinToString()

    private fun top(tag: String) = tag(tag).fetchSemanticsNode().boundsInRoot.top

    private fun gone(tag: String) = tag(tag).assertDoesNotExist()

    private fun answerPull(repo: String, title: String): JsonObject {
        val result =
            fake.forge.mergeablePull {
                put("number", 84)
                put("title", title)
            }
        return JsonObject(
            result + ("repository" to JsonObject(ScriptedLinks.repository(repo) - "host"))
        )
    }

    private fun TestScope.follow(label: String) {
        // The conversation may still be arriving when the session has just been opened.
        compose.waitUntil(10000) {
            flush()
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText(label).performTouchInput { click() }
        flush()
    }

    @Test
    fun anAnswerOpensAnUnlinkedPullAndBackKeepsTheReadingPosition() = runTest {
        val url = "https://www.github.com/ACME/Shop-Web/pull/84/?view=all#files"
        start(null, listOf(said(1, 10, "agent", "[Inspect]($url)")))
        fake.forge.enqueue("pullRequest", answerPull("shop-web", "Add delivery dates"))
        val label = compose.onNodeWithText("Inspect")
        compose.waitUntil(10000) {
            flush()
            compose.onAllNodesWithText("Inspect").fetchSemanticsNodes().isNotEmpty()
        }
        val top = label.fetchSemanticsNode().boundsInRoot.top
        follow("Inspect")
        awaitTag("forge-title")
        assertTrue(description("forge-title").contains("Add delivery dates"))
        assertEquals(JsonPrimitive(84), fake.params("forge.pullRequest").last()["number"])
        assertTrue(fake.params("links.add").isEmpty())
        assertTrue(fake.params("pullRequests.watch").isEmpty())
        press("back")
        awaitTag("conversation")
        assertEquals(top, label.fetchSemanticsNode().boundsInRoot.top, 1f)
    }

    @Test
    fun aChangedRepositoryCannotSupplyTheRequestedNumber() = runTest {
        val url = "https://github.com/acme/shop-web/pull/84#comment"
        start(null, listOf(said(1, 10, "agent", "[Read]($url)")))
        fake.forge.enqueue(
            "pullRequest",
            answerPull("shop-api", "Wrong pull"),
            answerPull("shop-web", "Right pull"),
        )
        follow("Read")
        awaitTag("retry-DETAIL")
        gone("forge-title")
        press("answer-url")
        compose.onNodeWithText(url).assertExists()
        press("cancel-link")
        press("retry-DETAIL")
        awaitTag("forge-title")
        assertTrue(description("forge-title").contains("Right pull"))
    }

    @Test
    fun anotherRepositoryAndCommitsStillAskBeforeLeaving() = runTest {
        val other = "https://github.com/acme/shop-api/pull/84"
        val commit = "https://github.com/acme/shop-web/commit/abcd123"
        start(null, listOf(said(1, 10, "agent", "[Other]($other)\n\n[Commit]($commit)")))
        for ((label, url) in listOf("Other" to other, "Commit" to commit)) {
            follow(label)
            compose.onNodeWithText(url).assertExists()
            press("cancel-link")
        }
        assertTrue(fake.params("forge.pullRequest").isEmpty())
    }

    @Test
    fun severalLinksStandInTheOrderOfTheServer() = runTest {
        sheet(ScriptedLinks.checkout())
        val rows = listOf(216, 215, 213, 206, 203).map { "link-shop-web-$it" }
        assertEquals(rows, rows.sortedBy(::top))
        assertEquals(
            "Pull request 216, Add the new checkout page, Checks failed, Watching",
            description(rows[0]),
        )
        assertEquals("Issue 203, Show the delivery cost earlier, Closed", description(rows[4]))
        assertEquals(1, fake.params("links.refresh").size)
        assertNull(fake.params("links.refresh").single()["force"])
        assertControls()
    }

    @Test
    fun aPullRequestAndAnIssueOpenTheirPageAndBackReturnsToTheSheet() = runTest {
        sheet(ScriptedLinks.checkout())
        press("link-shop-web-215")
        awaitTag("forge-title")
        gone("add-link")
        assertEquals(JsonPrimitive(215), fake.params("forge.pullRequest").last()["number"])
        press("back")
        awaitTag("link-shop-web-215")
        press("link-shop-web-206")
        awaitTag("forge-title")
        assertEquals(JsonPrimitive(206), fake.params("forge.issue").last()["number"])
        systemBack()
        flush()
        awaitTag("link-shop-web-206")
        press("close-links")
        gone("link-shop-web-206")
        tag("conversation").assertExists()
    }

    @Test
    @Config(qualifiers = "w752dp-h835dp")
    fun unfoldedTheLinkHasTheWholePageWithAWayBack() = runTest {
        sheet(ScriptedLinks.checkout())
        press("link-shop-web-216")
        awaitTag("forge-title")
        gone("forge-rows")
        press("back")
        awaitTag("link-shop-web-216")
    }

    @Test
    fun foldingKeepsTheSheetAndTheVisitedLink() = runTest {
        sheet(ScriptedLinks.checkout())
        press("add-link")
        tag("link-field").performTextInput("22")
        RuntimeEnvironment.setQualifiers("w752dp-h835dp")
        compose.activityRule.scenario.recreate()
        flush()
        awaitTag("link-field")
        tag("link-field").assertTextContains("22")
        press("link-shop-web-216")
        awaitTag("forge-title")
        RuntimeEnvironment.setQualifiers("w411dp-h960dp")
        compose.activityRule.scenario.recreate()
        flush()
        awaitTag("forge-title")
        press("back")
        awaitTag("link-shop-web-216")
    }

    @Test
    fun aLinkInAnotherRepositoryIsNamedAndOpensInTheBrowser() = runTest {
        val other = pull(9, "Export", repository = ScriptedLinks.repository("shop-api"))
        sheet(ScriptedLinks(listOf(pull(216), other)))
        assertEquals("Pull request 9, in shop-api, Export, Open", description("link-shop-api-9"))
        press("link-shop-api-9")
        compose.onNodeWithText("https://github.com/acme/shop-api/pull/9").assertExists()
        press("open-link")
        assertEquals(
            "https://github.com/acme/shop-api/pull/9",
            shadowOf(compose.activity).nextStartedActivity.dataString,
        )
        assertTrue(fake.params("forge.pullRequest").isEmpty())
        tag("link-shop-api-9").assertExists()
    }

    @Test
    fun onePullRequestOpensDirectlyAndTheMenuLeadsToTheSheet() = runTest {
        start(ScriptedLinks(listOf(pull(216) { put("main", true) })))
        press("session-links")
        awaitTag("forge-title")
        press("back")
        tag("conversation").assertExists()
        gone("add-link")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        press("menu-links")
        awaitTag("link-shop-web-216")
    }

    @Test
    fun theMenuInTheListSaysHowManyAreLinkedAndOpensThem() = runTest {
        start(ScriptedLinks(listOf(pull(216), pull(217)), listOf(issue(206))))
        press("back")
        more("s1")
        tag("menu-links").assertTextEquals("Linked PRs and issues", "3")
        press("menu-links")
        tag("conversation").assertExists()
        awaitTag("link-shop-web-216")
    }

    @Test
    fun aWatchThatWaitsForTheSignInOffersItInTheSheet() = runTest {
        val paused =
            ScriptedLinks.watch +
                mapOf("state" to "paused", "reason" to "signed-out").mapValues {
                    JsonPrimitive(it.value)
                }
        val links = ScriptedLinks(listOf(pull(216) { put("watch", JsonObject(paused)) }))
        start(links, features = listOf(GITHUB_SIGN_IN))
        press("back")
        more("s1")
        press("menu-links")
        awaitTag("links-sign-in")
    }

    @Test
    fun issuesOnlyHaveTheirIconAndCountInTheHeader() = runTest {
        start(ScriptedLinks(issues = listOf(issue(206), issue(203))))
        assertEquals("Linked: 2 issues", description("session-links"))
        press("session-links")
        awaitTag("link-shop-web-206")
        press("close-links")
        press("back")
        compose.onNodeWithTag("row-pull", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun theListAndTheHeaderSayTheCountAndTheState() = runTest {
        start(ScriptedLinks.checkout())
        assertEquals("Linked: 3 pull requests, failed", description("session-links"))
        press("back")
        compose.onNodeWithTag("row-pulls", useUnmergedTree = true).assertTextEquals("3")
        assertTrue(description("session-s1").contains(", 3 pull requests, failed"))
    }

    @Test
    fun anOlderServerHasTheIconWithoutACountOrASheet() = runTest {
        start(null)
        gone("session-links")
        fake.change(
            linkedRow("s1").sessionData {
                val pull = linkedRow().getValue("data").jsonObject.getValue("pullRequest")
                put("pullRequest", JsonObject(pull.jsonObject + ("failed" to JsonPrimitive(1))))
            }
        )
        flush()
        assertEquals("Linked: 1 pull request, failed", description("session-links"))
        press("session-links")
        awaitTag("forge-title")
        assertTrue(fake.calls.none { it.method.startsWith("links.") })
        press("back")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        press("menu-links")
        awaitTag("forge-title")
        assertTrue(fake.calls.none { it.method.startsWith("links.") })
    }

    @Test
    fun aStackIsOneGroupThatKnowsItsRealSize() = runTest {
        sheet(
            ScriptedLinks(
                listOf(
                    pull(1, "Bottom") { layer("a", 1, 3) },
                    pull(3, "Top") { layer("a", 3, 3) },
                    pull(5, "Under") { layer("b", 1, 2) },
                    pull(6, "Over") { layer("b", 2, 2) },
                    pull(7, "Alone"),
                ),
                stacks = listOf(stack("a", 3, 1, 3), stack("b", 2, 5, 6)),
            )
        )
        compose.onNodeWithText("Stack of 3 on main").assertExists()
        compose.onNodeWithText("Stack of 2 on main").assertExists()
        val rows = listOf(3, 1, 6, 5, 7).map { "link-shop-web-$it" }
        assertEquals(rows, rows.sortedBy(::top))
        assertTrue(description(rows[0]).endsWith("Layer 3 of 3 on main, counted from the bottom"))
    }

    @Test
    fun fiftyLinksScroll() = runTest {
        start(ScriptedLinks((1..50).map { pull(it) }, (51..100).map { issue(it) }))
        assertEquals("Linked: 50 pull requests, open", description("session-links"))
        press("session-links")
        tag("links").performScrollToNode(hasTestTag("link-shop-web-50"))
        tag("link-shop-web-50").assertIsDisplayed()
        tag("links").performScrollToNode(hasTestTag("link-shop-web-100"))
        tag("link-shop-web-100").assertIsDisplayed()
    }

    @Test
    fun unlinkingWorksAtOnceAndCanBeUndone() = runTest {
        sheet(ScriptedLinks.checkout())
        val gate = fake.hold("links.remove")
        menu(215, "unlink")
        gone("link-shop-web-215")
        gate.complete(Unit)
        flush()
        assertEquals(4, linked.pulls.size + linked.issues.size)
        val list = tag("links").getBoundsInRoot()
        assertTrue(tag("undo-unlink").getBoundsInRoot().bottom <= list.bottom)
        press("undo-unlink")
        awaitTag("link-shop-web-215")
        gone("undo-unlink")
        assertEquals(3, linked.pulls.size)
    }

    @Test
    fun twoPullRequestsCanBeWatchedAtOnce() = runTest {
        sheet(ScriptedLinks.checkout())
        menu(215, "watch-link")
        assertTrue(description("link-shop-web-215").endsWith("Watching"))
        assertTrue(description("link-shop-web-216").endsWith("Watching"))
        menu(216, "watch-link")
        assertFalse(description("link-shop-web-216").endsWith("Watching"))
        press("menu-link-shop-web-213")
        gone("watch-link")
        tag("copy-link").assertExists()
    }

    @Test
    fun aLinkIsAddedByAddressAndARefusalIsSaidInWords() = runTest {
        sheet(ScriptedLinks.checkout())
        press("add-link")
        tag("save-link").assertIsNotEnabled()
        tag("link-field").performTextInput("tomorrow")
        press("save-link")
        compose.onNodeWithText("Enter a number, or the address of a PR or an issue.").assertExists()
        fake.failNext("links.add", "not_found", "There is no #999 in acme/shop-web.")
        tag("link-field").performTextReplacement("999")
        flush()
        gone("link-failure")
        press("save-link")
        compose.onNodeWithText("There is no #999 in acme/shop-web.").assertExists()
        tag("link-field").performTextReplacement(" https://github.com/acme/shop-web/pull/220 ")
        tag("link-field").performImeAction()
        flush()
        gone("link-field")
        tag("links").performScrollToNode(hasTestTag("link-shop-web-220"))
        assertEquals(
            JsonPrimitive("https://github.com/acme/shop-web/pull/220"),
            fake.params("links.add").last()["url"],
        )
    }

    @Test
    fun oneThatCannotBeReadSaysSoAndTheOthersStay() = runTest {
        sheet(ScriptedLinks.checkout())
        linked.problems = listOf(linked.problem(linked.pulls[1]))
        compose.runOnUiThread {
            tag("links")
                .fetchSemanticsNode()
                .config[SemanticsActions.CustomActions]
                .single { it.label == "Refresh" }
                .action()
        }
        flush()
        assertEquals(JsonPrimitive(true), fake.params("links.refresh").last()["force"])
        assertTrue(
            description("link-shop-web-215").endsWith("Could not be read. GitHub did not answer.")
        )
        assertFalse(description("link-shop-web-216").contains("Could not be read"))
    }

    @Test
    fun pullingDownReadsEverythingAgain() = runTest {
        sheet(ScriptedLinks.checkout())
        val gate = fake.hold("links.refresh")
        tag("links").performTouchInput { swipeDown(top, top + 300.dp.toPx()) }
        flush()
        assertEquals(JsonPrimitive(true), fake.params("links.refresh").last()["force"])
        compose.onNodeWithContentDescription("Refreshing").assertExists()
        gate.complete(Unit)
        flush()
        compose.onNodeWithContentDescription("Refreshing").assertDoesNotExist()
    }

    @Test
    fun aChangeArrivesWhileTheSheetIsOpen() = runTest {
        sheet(ScriptedLinks.checkout())
        linked.change(
            pulls = listOf(pull(216, "Add the new checkout page", "merged"), pull(230) { odd() }),
            issues = emptyList(),
        )
        fake.linksChanged("s1")
        flush()
        assertEquals(
            "Pull request 216, Add the new checkout page, Merged",
            description("link-shop-web-216"),
        )
        assertEquals("Pull request 230, Pull 230, Open", description("link-shop-web-230"))
        gone("link-shop-web-206")
    }

    private fun JsonObjectBuilder.odd() {
        put("urgency", "a word of tomorrow")
        put("review", "a word of tomorrow")
        checks("none")
    }

    @Test
    fun loadingEmptyAndErrorStates() = runTest {
        lateinit var gate: kotlinx.coroutines.CompletableDeferred<Unit>
        start(ScriptedLinks.checkout()) {
            gate = fake.hold("links.list")
            fake.failNext("links.list", "internal", "The store is busy.")
            fake.failNext("links.refresh", "internal", "The store is busy.")
        }
        press("session-links")
        gate.complete(Unit)
        flush()
        compose.onNodeWithText("The store is busy.").assertExists()
        press("retry-links")
        awaitTag("link-shop-web-216")
        linked.change(emptyList(), emptyList())
        fake.linksChanged("s1")
        flush()
        compose.onNodeWithText("Nothing is linked to this session.").assertExists()
    }

    @Test
    fun withoutAConnectionTheLinksStayButCannotBeChanged() = runTest {
        sheet(ScriptedLinks.checkout())
        fake.drop()
        flush()
        tag("link-shop-web-216").assertExists()
        tag("add-link").assertIsNotEnabled()
        press("menu-link-shop-web-216")
        tag("unlink").assertIsNotEnabled()
        tag("copy-link").assertIsEnabled()
    }

    @Test
    @Config(qualifiers = "w360dp-h740dp")
    fun aLargeTextIsNotCutOff() = runTest {
        sheet(ScriptedLinks.checkout())
        val sessions = checkNotNull(shell.machines.value!!.single().sessions)
        val view = checkNotNull(sessions.links.sheet)
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    CompositionLocalProvider(LocalDensity provides Density(1f, 2f)) {
                        LinkedSheet(sessions, view, false) {}
                    }
                }
            }
        }
        flush()
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        val texts =
            compose
                .onAllNodes(hasAnyAncestor(hasTestTag("links")), useUnmergedTree = true)
                .fetchSemanticsNodes()
                .mapNotNull { it.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action }
        assertTrue(texts.isNotEmpty())
        assertTrue(texts.all { it(layouts) })
        assertTrue(layouts.none { it.hasVisualOverflow || it.isLineEllipsized(it.lineCount - 1) })
        assertControls()
    }

    private fun said(index: Int, time: Long, by: String, text: String = "message $index") =
        buildJsonObject {
            put("id", "i$index")
            put("seq", index)
            put("rev", index)
            put("time", time)
            put("kind", by)
            put("text", text)
            if (by == "agent") {
                put("author", "Agent")
                put("model", JsonNull)
                put("streaming", false)
            }
        }

    @Test
    fun laterLinksStayOffEarlierTurns() = runTest {
        start(
            ScriptedLinks(
                listOf(
                    pull(216) {
                        put("linkedAt", 300)
                        put("linkedBy", "tool")
                    }
                )
            ),
            (1..300).map { said(it, it.toLong(), "user") },
        )
        loaded("card-link-shop-web-216")
        val sessions = checkNotNull(shell.machines.value!!.single().sessions)
        val target = fake.hold("timeline.fetch")
        val newer = fake.hold("timeline.fetch")
        sessions.place = SessionPlace("s1", "i40", 40)
        flush()
        target.complete(Unit)
        repeat(6) { flush() }
        awaitTag("item-i40")
        gone("card-link-shop-web-216")
        newer.complete(Unit)
    }

    @Test
    fun severalOfOneTurnAreOneCardAndEachOpensItsOwn() = runTest {
        fun JsonObjectBuilder.at(time: Int, by: String = "tool") {
            put("linkedAt", time)
            put("linkedBy", by)
        }
        start(
            ScriptedLinks(
                listOf(
                    pull(216) { at(130) },
                    pull(215) { at(120, "created") },
                    pull(214) { at(125, "person") },
                    pull(300) { at(250) },
                )
            ),
            listOf(
                said(1, 100, "user"),
                said(2, 110, "agent"),
                said(3, 200, "user"),
                said(4, 210, "agent"),
            ),
        )
        loaded("card-link-shop-web-300")
        assertEquals(2, compose.onAllNodesWithTag("links-card").fetchSemanticsNodes().size)
        gone("card-link-shop-web-214")
        val order = listOf("item-i2", "card-link-shop-web-215", "card-link-shop-web-216", "item-i3")
        assertEquals(order, order.sortedBy(::top))
        assertTrue(top("card-link-shop-web-300") > top("item-i4"))
        press("card-link-shop-web-215")
        awaitTag("forge-title")
        assertEquals(JsonPrimitive(215), fake.params("forge.pullRequest").last()["number"])
        press("back")
        awaitTag("card-link-shop-web-215")
        gone("add-link")
    }
}
