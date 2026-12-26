package io.github.wilsonwan.whaleshark

import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
import android.app.ApplicationExitInfo.REASON_CRASH_NATIVE
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.webkit.WebView
import androidx.activity.ComponentDialog
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

private const val FAILED = "This visual did not load."
private const val STOPPED = "This visual stopped the app last time."

@Config(shadows = [ConversationClock::class, PageCalls::class])
class VisualsTest : ConversationFixture() {
    @Before
    fun install() {
        provider()
        PageCalls.reset()
    }

    private fun tag(id: String) = compose.onNodeWithTag(id)

    private fun views(): List<WebView> = compose.runOnIdle {
        val dialogs = ShadowDialog.getShownDialogs()
        val windows =
            listOf(compose.activity.window) +
                dialogs.filter { it.isShowing }.mapNotNull { it.window }
        windows.flatMap { it.decorView.webViews() }.distinct()
    }

    private fun WebView.html() =
        request()!!.data.readBytes().decodeToString().substringAfter("</style>")

    private suspend fun TestScope.rest(millis: Long = 100) {
        repeat(3) {
            settle()
            delay(millis)
        }
        settle()
    }

    private suspend fun TestScope.start(
        html: String = "one",
        title: String = "Chart",
        rows: Int = 0,
    ): FakeMachine {
        val fake = open(rows) { showPage("s", "chart", title, html) }
        await(hasTestTag("visual-chart"))
        rest()
        return fake
    }

    private suspend fun TestScope.tap(id: String) {
        tag(id).performClick()
        rest()
    }

    private fun shows(frames: Int = 1) =
        compose.awaitNodes(hasTestTag("visual-loading"), 0).also {
            assertEquals(frames, views().size)
        }

    @Test
    fun thePageMenuQuotesTheShownTitleInEitherDraft() = runTest {
        open(0) {
            drop()
            haveSideChats()
            connect()
            showPage("s", "chart", "Map", "<p>River</p>")
        }
        await(hasTestTag("visual-chart"))
        rest()
        shows()
        val view = views().single()
        val callback =
            object : ActionMode.Callback {
                override fun onCreateActionMode(mode: ActionMode, menu: Menu) = true

                override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = true

                override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = false

                override fun onDestroyActionMode(mode: ActionMode) {}
            }
        fun choose(label: String, text: String) {
            compose.runOnIdle {
                PageCalls.everyAnswer = JsonPrimitive(text).toString()
                val menu = checkNotNull(view.startActionMode(callback)).menu
                val item = (0 until menu.size()).map(menu::getItem).single { it.title == label }
                org.robolectric.util.ReflectionHelpers.callInstanceMethod<Boolean>(item, "invoke")
            }
        }
        choose("Ask about this", "River")
        rest()
        val main = checkNotNull(sessions.composer)
        val aside = sessions.sideChat("s")
        assertEquals(
            Excerpt(ExcerptKind.CITED, "the page “Map”", "River"),
            main.draft.excerpts.single(),
        )
        assertTrue(aside.draft.excerpts.isEmpty())
        choose("Side chat", "Bridge")
        rest()
        assertEquals(
            Excerpt(ExcerptKind.CITED, "the page “Map”", "Bridge"),
            aside.draft.excerpts.single(),
        )
        assertEquals("River", main.draft.excerpts.single().text)
    }

    @Test
    fun thePageIsPartOfTheReplyInItsOwnHeight() = runTest {
        start(title = "A\u202eB")
        shows()
        assertEquals("one", views().single().html())
        tag("visual-frame-chart").assertHeightIsEqualTo(300.dp).assertIsDisplayed()
        tag("visual-chart").assertContentDescriptionEquals("Visual: Ahidden character U+202EB")
        tag("visual-all-chart").assertDoesNotExist()
    }

    @Test
    fun aTallPageIsCutAndShowAllOpensIt() = runTest {
        PageCalls.contentHeight = 460
        start()
        tag("visual-frame-chart").assertHeightIsEqualTo(460.dp)
        tag("visual-all-chart").assertDoesNotExist()
        views().single().calls.height = 5000
        rest()
        tag("visual-frame-chart").assertHeightIsEqualTo(400.dp)
        tap("visual-all-chart")
        tag("visual-screen").assertIsDisplayed()
    }

    @Test
    fun fullScreenShowsTheSameRunningPageAndGivesItBack() = runTest {
        val fake = start()
        val view = views().single()
        for (close in listOf("visual-close", "back")) {
            tap("visual-full-chart")
            tag("visual-screen").assertIsDisplayed()
            assertEquals(
                "Visual: Chart",
                tag("visual-screen").fetchSemanticsNode().config[SemanticsProperties.PaneTitle],
            )
            assertSame(view, views().single())
            assertTrue(sessions.visuals!!.full!!.visual.frame!!.whole)
            assertTrue(sessions.timeline.value!!.snapshot.value.items.isNotEmpty())
            if (close == "back")
                compose.runOnUiThread {
                    (ShadowDialog.getLatestDialog() as ComponentDialog)
                        .onBackPressedDispatcher
                        .onBackPressed()
                }
            else tag(close).performClick()
            rest()
            tag("visual-screen").assertDoesNotExist()
            assertSame(view, views().single())
            assertFalse(shadowOf(view).wasDestroyCalled())
            tag("visual-frame-chart").assertHeightIsEqualTo(300.dp)
        }
        assertEquals(1, fake.params("pages.read").size)
    }

    @Test
    fun reloadStartsThePageAgainInItsPlace() = runTest {
        val fake = start()
        val first = views().single()
        tap("visual-menu-chart")
        tap("visual-reload")
        val second = views().single()
        assertTrue(shadowOf(first).wasDestroyCalled())
        assertNotEquals(shadowOf(first).lastLoadedUrl, shadowOf(second).lastLoadedUrl)
        assertEquals(2, fake.params("pages.read").size)
        tag("visual-screen").assertDoesNotExist()
    }

    @Test
    fun aReplacedPageChangesInPlaceAndARemovedOneSaysSo() = runTest {
        val fake = start()
        val first = views().single()
        fake.showPage("s", "chart", "Newer", "two")
        rest()
        assertTrue(shadowOf(first).wasDestroyCalled())
        assertEquals("two", views().single().html())
        text("Newer").assertIsDisplayed()
        tap("visual-full-chart")
        fake.showPage("s", "chart", "Newest", "three")
        rest()
        assertEquals("three", views().single().html())
        tap("visual-close")
        fake.showPage("s", "chart", "Gone", null)
        rest()
        shows(0)
        text("Gone · $VISUAL_REMOVED").assertIsDisplayed()
        tag("visual-menu-chart").assertDoesNotExist()
        fake.showPage("s", "chart", "Back", "four")
        rest()
        assertEquals("four", views().single().html())
    }

    private suspend fun TestScope.versions(vararg pages: String): FakeMachine {
        val fake = open(0) { for (page in pages) showPage("s", "chart", "Title of $page", page) }
        await(hasTestTag("visual-chart"))
        rest()
        return fake
    }

    private fun step(text: String?) =
        if (text == null) tag("visual-versions-chart").assertDoesNotExist()
        else tag("visual-versions-chart").assertTextEquals(text)

    @Test
    fun theStepsShowEachVersionAndTheNewestComesFirst() = runTest {
        val fake = versions("one", "two", "three")
        assertEquals("three", views().single().html())
        step("3 of 3")
        tag("visual-later-chart").assertIsNotEnabled()
        tap("visual-earlier-chart")
        tap("visual-earlier-chart")
        step("1 of 3")
        assertEquals("one", views().single().html())
        text("Title of one").assertIsDisplayed()
        tag("visual-chart").assertContentDescriptionEquals("Visual: Title of one")
        tag("visual-earlier-chart").assertIsNotEnabled()
        tap("visual-later-chart")
        tap("visual-later-chart")
        step("3 of 3")
        text("Title of three").assertIsDisplayed()
        assertEquals("three", views().single().html())
        assertFalse("version" in fake.params("pages.read").last())
        fake.drop()
        rest()
        tag("visual-earlier-chart").assertIsNotEnabled()
    }

    @Test
    fun theStepsStandBesideTheTitleWhileThereIsRoom() = runTest {
        versions("one", "two")
        assertTrue(top("visual-earlier-chart") < bottom("Title of two"))
    }

    @Test
    @Config(fontScale = 2f)
    fun largeTextPutsTheStepsBelowTheTitle() = runTest {
        versions("one", "two")
        assertTrue(top("visual-earlier-chart") >= bottom("Title of two"))
        tag("visual-full-chart").performClick()
        rest()
        val inFull = hasAnyAncestor(hasTestTag("visual-screen"))
        compose.onNode(hasTestTag("visual-versions-chart") and inFull).assertTextEquals("2 of 2")
    }

    private fun top(name: String) = tag(name).fetchSemanticsNode().boundsInRoot.top

    private fun bottom(title: String) = text(title).fetchSemanticsNode().boundsInRoot.bottom

    @Test
    fun oneVersionOrAnOlderServerHasNoSteps() = runTest {
        val fake = start()
        step(null)
        fake.keepsVersions = false
        fake.showPage("s", "chart", "Newer", "two")
        rest()
        assertEquals("two", views().single().html())
        step(null)
        tap("visual-menu-chart")
        tag("visual-go-back").assertDoesNotExist()
    }

    @Test
    fun aNewVersionLeavesAnOlderOneInView() = runTest {
        val fake = versions("one", "two")
        tap("visual-earlier-chart")
        val view = views().single()
        tap("visual-full-chart")
        fake.showPage("s", "chart", "Title of three", "three")
        rest()
        assertSame(view, views().single())
        assertEquals(
            "1 of 3",
            compose
                .onNode(
                    hasTestTag("visual-versions-chart") and
                        hasAnyAncestor(hasTestTag("visual-screen"))
                )
                .fetchSemanticsNode()
                .config[SemanticsProperties.Text]
                .single()
                .text,
        )
        tap("visual-close")
        step("1 of 3")
        for (page in 4..11) fake.showPage("s", "chart", "Title of $page", "$page")
        rest()
        step("1 of 10")
        assertEquals("two", views().single().html())
    }

    @Test
    fun goingBackMakesANewVersionOnceAndKeepsThePageRunning() = runTest {
        val fake = versions("one", "two")
        tap("visual-menu-chart")
        tag("visual-go-back").assertDoesNotExist()
        tap("visual-reload")
        tap("visual-earlier-chart")
        val view = views().single()
        val gate = fake.hold("pages.restore")
        repeat(2) {
            tap("visual-menu-chart")
            tap("visual-go-back")
        }
        gate.complete(Unit)
        rest()
        step("3 of 3")
        assertSame(view, views().single())
        assertEquals("one", view.html())
        val asked = fake.params("pages.restore").single()
        assertEquals(JsonPrimitive(1), asked["version"])
        tap("visual-earlier-chart")
        assertEquals("two", views().single().html())
    }

    @Test
    fun aRefusedGoBackSaysWhyUntilThePersonStepsOn() = runTest {
        val fake = versions("one", "two")
        tap("visual-earlier-chart")
        fake.failNext("pages.restore", "session_archived", "The session is archived.")
        tap("visual-menu-chart")
        tap("visual-go-back")
        text("Could not go back to this one. The session is archived.").assertIsDisplayed()
        step("1 of 2")
        tap("visual-later-chart")
        tag("visual-problem").assertDoesNotExist()
    }

    @Test
    fun aVersionThatIsGoneGivesWayToTheNewest() = runTest {
        val fake = versions("one", "two")
        fake.failNext("pages.read", "not_found", "gone")
        tap("visual-earlier-chart")
        step("2 of 2")
        assertEquals("two", views().single().html())
    }

    @Test
    fun aPageRemovedWhileItIsReadSaysSo() = runTest {
        val fake = open(0) { showPage("s", "chart", "Chart", "one") }
        fake.failNext("pages.read", "page_removed", "lost")
        await(hasTestTag("visual-chart"))
        rest()
        text("Chart · $VISUAL_REMOVED").assertIsDisplayed()
    }

    @Test
    fun whatWentWrongIsSaidInOneBoxWithAWayOn() = runTest {
        val fake = open(0) { showPage("s", "chart", "Chart", "one") }
        fake.failNext("pages.read", "unknown_method", "old")
        await(hasTestTag("visual-chart"))
        rest()
        text("The server is too old to show visuals here.").assertIsDisplayed()
        tag("visual-again").assertDoesNotExist()
        for (code in listOf("internal", "other")) {
            if (code == "other") {
                fake.showPage("s", "other", "Other", "two")
                rest()
                fake.nextPageRead = "other"
            } else fake.failNext("pages.read", code, "secret detail")
            tap("visual-menu-chart")
            tap("visual-reload")
            text(FAILED).assertIsDisplayed()
            text("secret detail").assertDoesNotExist()
            shows(if (code == "other") 1 else 0)
        }
        tap("visual-again")
        assertEquals(setOf("one", "two"), views().map { it.html() }.toSet())
    }

    @Test
    fun anOldWebViewNeverGetsThePage() = runTest {
        provider("151.0")
        start()
        text("Update Android System WebView to see this visual.").assertIsDisplayed()
        shows(0)
        tap("visual-full-chart")
        shows(0)
    }

    @Test
    fun aPageThatLeavesOrStopsShowsTheBoxUntilItIsTriedAgain() = runTest {
        val fake = start()
        for (kind in listOf("leaves", "gone")) {
            val view = views().single()
            compose.runOnIdle {
                val client = shadowOf(view).webViewClient
                if (kind == "gone") client.onRenderProcessGone(view, null)
                else
                    client.shouldOverrideUrlLoading(
                        view,
                        Resource("https://other.invalid", gesture = false),
                    )
            }
            rest()
            text(FAILED).assertIsDisplayed()
            shows(0)
            fake.drop()
            rest()
            fake.connect()
            rest()
            text(FAILED).assertIsDisplayed()
            tap("visual-again")
            shows()
        }
    }

    private fun TestScope.notes(end: ProcessEnd? = null) =
        VisualNotes(
            { compose.activity.noBackupFilesDir },
            backgroundScope,
            StandardTestDispatcher(testScheduler),
            main = { it.run() },
            end = { _, _ -> end },
        )

    private fun chart(version: Long = 1) = VisualKey("s", "chart", version)

    private suspend fun TestScope.startAfterACrash(): FakeMachine {
        notes().appears(chart())
        visualNotes = notes(ProcessEnd(REASON_CRASH_NATIVE, IMPORTANCE_FOREGROUND))
        return start()
    }

    @Test
    fun aVisualThatStoppedTheAppWaitsForShowAndTheRestWorks() = runTest {
        val fake = startAfterACrash()
        text(STOPPED).assertIsDisplayed()
        shows(0)
        fake.showPage("s", "other", "Other", "two")
        rest()
        assertEquals("two", views().single().html())
        fake.drop()
        rest()
        fake.connect()
        rest()
        text(STOPPED).assertIsDisplayed()
        tag("visual-again").assertTextEquals("Show")
        tap("visual-again")
        shows(2)
        text(STOPPED).assertDoesNotExist()
        rest(1000)
        assertFalse(notes().stopped(chart()))
    }

    @Test
    fun aVisualThatStoppedTheAppWaitsInFullScreenToo() = runTest {
        startAfterACrash()
        tap("visual-full-chart")
        val inFull = hasAnyAncestor(hasTestTag("visual-screen"))
        compose.onNode(hasTestTag("visual-again") and inFull).performClick()
        rest(600)
        shows()
    }

    @Test
    fun aNewerVersionOfAVisualThatStoppedTheAppShows() = runTest {
        val fake = startAfterACrash()
        fake.showPage("s", "chart", "Newer", "two")
        rest()
        assertEquals("two", views().single().html())
        rest(1000)
        assertTrue(notes().stopped(chart()))
        assertFalse(notes().stopped(chart(2)))
    }

    private fun noted() = compose.activity.noBackupFilesDir.resolve("visual-notes").exists()

    @Test
    fun aVisualIsNotedUntilItIsDrawnAndWhenItMoves() = runTest {
        visualNotes = notes()
        PageCalls.finishes = false
        PageCalls.contentHeight = 0
        start()
        rest(1000)
        assertTrue(noted())
        val view = views().single()
        view.calls.height = 300
        compose.runOnIdle { shadowOf(view).webViewClient.onPageFinished(view, view.url) }
        rest(1000)
        assertFalse(noted())
        tag("visual-full-chart").performClick()
        settle()
        assertTrue(noted())
        rest(1000)
        assertFalse(noted())
    }

    @Test
    fun aVisualThatNobodySeesIsNotNoted() = runTest {
        visualNotes = notes()
        PageCalls.finishes = false
        PageCalls.contentHeight = 0
        start()
        assertTrue(noted())
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rest()
        assertFalse(noted())
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rest()
        assertTrue(noted())
    }

    @Test
    fun aPageStartsAgainWhenOneDrawnOutOfSightMayHaveEndedIt() = runTest {
        start()
        val view = views().single()
        sessions.drawing = { true }
        compose.runOnIdle { shadowOf(view).webViewClient.onRenderProcessGone(view, null) }
        rest()
        text(FAILED).assertDoesNotExist()
        shows()
        assertNotSame(view, views().single())
    }

    @Test
    fun aPageThatHangsIsEndedAlongWithAllThatShareItsProcess() = runTest {
        open(0) {
            showPage("s", "one", "One", "one")
            showPage("s", "two", "Two", "two")
        }
        await(hasTestTag("visual-two"))
        rest()
        shows(2)
        val views = views()
        delay(30_000)
        settle()
        shows(2)
        PageCalls.hanging = true
        delay(7_000)
        settle()
        shows(2)
        delay(5_000)
        settle()
        shows(0)
        assertTrue(views.all { it.calls.ended && shadowOf(it).wasDestroyCalled() })
        compose.onAllNodesWithText(FAILED).assertCountEquals(2)
        PageCalls.hanging = false
        tag("visual-one").performScrollTo()
        compose.onAllNodesWithTag("visual-again").onFirst().performClick()
        rest()
        shows(1)
    }

    @Test
    fun onlySixPagesRunAndTheOthersKeepTheirPlace() = runTest {
        PageCalls.contentHeight = 40
        open(0) { for (i in 1..9) showPage("s", "p$i", "Page $i", "page $i") }
        await(hasTestTag("visual-p9"))
        rest()
        assertEquals(MAX_LIVE, views().size)
        val waiting = compose.onAllNodesWithTag("visual-loading").fetchSemanticsNodes().size
        assertTrue(waiting > 0)
        timeline.performScrollToIndex(0)
        rest()
        assertEquals(MAX_LIVE, views().size)
        tap("visual-full-p1")
        assertEquals(MAX_LIVE, views().size)
        val full = sessions.visuals!!.full!!.visual
        assertEquals("p1", full.id)
        assertNotNull(full.frame)
    }

    @Test
    fun aPageFarFromTheScreenIsLetGoOnlyWhenOthersNeedItsRunAndTheFullOneNever() = runTest {
        val fake =
            open(0) {
                for (i in 1..9) {
                    showPage("s", "p$i", "Page $i", "page $i")
                }
            }
        await(hasTestTag("visual-p9"))
        rest()
        tap("visual-full-p9")
        val full = views().single { it.parent === sessions.visuals!!.full!!.visual.frame }
        for (i in 10..20) fake.showPage("s", "p$i", "Page $i", "page $i")
        rest()
        assertFalse(shadowOf(full).wasDestroyCalled())
        assertTrue(views().size <= MAX_LIVE)
        tap("visual-close")
        timeline.performScrollToIndex(0)
        rest()
        assertTrue(views().size <= MAX_LIVE)
        tag("visual-frame-p1").assertHeightIsEqualTo(300.dp)
    }

    @Test
    fun aPageThatIsOnlyFullScreenRunsBeforeAllNearTheScreen() = runTest {
        PageCalls.contentHeight = 40
        open(0) { for (i in 1..30) showPage("s", "p$i", "Page $i", "page $i") }
        await(hasTestTag("visual-p30"))
        rest()
        tag("visual-p1").assertDoesNotExist()
        val far = sessions.visuals!!.hold("p1", "Page 1")
        compose.runOnIdle { sessions.visuals!!.open(far) }
        rest()
        assertEquals("page 1", (far.frame!!.getChildAt(0) as WebView).html())
        assertEquals(MAX_LIVE, views().size)
    }

    @Test
    fun withoutAConnectionARunningPageStaysAndANewOneSaysWhy() = runTest {
        val fake = start()
        val view = views().single()
        fake.drop()
        rest()
        assertSame(view, views().single())
        tap("visual-menu-chart")
        tag("visual-reload").assertIsNotEnabled()
        tag("visual-others").assertIsNotEnabled()
        fake.connect()
        rest()
        assertSame(view, views().single())
        val gate = fake.hold("pages.read")
        fake.showPage("s", "chart", "Chart", "two")
        rest()
        tag("visual-loading").assertExists()
        fake.drop()
        rest()
        compose
            .onNode(
                hasText("Not connected to test.") and hasAnyAncestor(hasTestTag("visual-notice")),
                useUnmergedTree = true,
            )
            .assertIsDisplayed()
        shows(0)
        fake.connect()
        rest()
        assertEquals("two", views().single().html())
        gate.complete(Unit)
        rest()
        shows()
    }

    @Test
    fun aPageThatIsServedLateNeverReachesAnotherConversation() = runTest {
        start()
        val view = views().single()
        sessions.selected.value = null
        rest()
        assertTrue(shadowOf(view).wasDestroyCalled())
        assertEquals(403, view.request()!!.statusCode)
        assertNull(sessions.visuals)
    }

    @Test
    fun theMenuLeadsToTheOtherVisualsOfTheSession() = runTest {
        val fake =
            open(0) {
                showPage("s", "old", "Before history", "old")
                showPage("s", "gone", "Gone", null)
                for (i in 3..60) publish("s", row(i))
                showPage("s", "chart", "Now", "now")
            }
        await(hasTestTag("visual-chart"))
        rest()
        tap("visual-menu-chart")
        val late = fake.hold("pages.list")
        tap("visual-others")
        text("Loading…").assertIsDisplayed()
        late.complete(Unit)
        rest()
        tag("visual-open-chart").assertDoesNotExist()
        tag("visual-open-gone").assertIsNotEnabled()
        tap("visual-open-old")
        tag("visual-screen").assertIsDisplayed()
        assertTrue(views().any { it.html() == "old" })
        fake.showPage("s", "old", "Before history", null)
        rest()
        text(VISUAL_REMOVED).assertIsDisplayed()
        tap("visual-close")
        tag("visual-screen").assertDoesNotExist()
    }

    @Test
    fun aSessionWithOneVisualSaysThereIsNoOther() = runTest {
        val fake = start()
        tap("visual-menu-chart")
        tap("visual-others")
        tag("visuals-none").assertIsDisplayed()
        fake.failNext("pages.list", "internal", "Could not list")
        fake.showPage("s", "other", "Other", "two")
        rest()
        tag("visuals-failed").assertIsDisplayed()
    }

    @Test
    fun aPageThatOnlyFillsItsWindowGetsAHeight() = runTest {
        PageCalls.contentHeight = 0
        start()
        assertEquals(1, views().size)
        delay(1000)
        rest()
        tag("visual-frame-chart").assertHeightIsEqualTo(320.dp)
        shows()
    }

    @Test
    fun aGrowingPageAtTheBottomLeavesTheEndInView() = runTest {
        val fake = start(rows = 0)
        fake.publish("s", *(2..12).map { row(it) }.toTypedArray())
        settle()
        await(hasText("message 12"))
        views().single().calls.height = 390
        rest()
        text("message 12").assertIsDisplayed()
        tag("jump-latest").assertDoesNotExist()
    }

    @Test
    fun aRunningPageOutlivesItsActivity() = runTest {
        val app = compose.activity.application as ScriptedApp
        await(hasTestTag("add"))
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s")),
            )
        fake.connect()
        fake.showPage("s", "chart", "Chart", "kept")
        app.sessions = { _, project ->
            MachineSessions(
                    fake,
                    "test",
                    backgroundScope,
                    project,
                    StandardTestDispatcher(testScheduler),
                    clock = testScheduler.timeSource,
                )
                .also { sessions = it }
        }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("search"))
        tap("session-s")
        await(hasTestTag("visual-chart"))
        rest()
        val before = views().single()
        tap("visual-full-chart")
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        rest()
        assertSame(before, views().single())
        assertFalse(shadowOf(before).wasDestroyCalled())
        tag("visual-screen").assertIsDisplayed()
        compose.runOnIdle {
            app.lock.confirm = { _, _, _ -> }
            app.lock.turn(true)
            app.lock.leaving()
            app.lock.shown()
        }
        rest()
        tag("app-lock").assertIsDisplayed()
        tag("visual-screen").assertIsNotDisplayed()
        compose.runOnIdle { app.lock.unlocked() }
        rest()
        tag("visual-screen").assertIsDisplayed()
        assertSame(before, views().single())
        tap("visual-close")
        assertEquals(1, fake.params("pages.read").size)
    }

    @Test
    fun aPageEndedInTheBackgroundStartsAgainQuietly() = runTest {
        start()
        val view = views().single()
        val scenario = compose.activityRule.scenario
        scenario.moveToState(Lifecycle.State.CREATED)
        settle()
        PageCalls.hanging = true
        delay(60_000)
        assertFalse(shadowOf(view).wasDestroyCalled())
        compose.runOnUiThread { shadowOf(view).webViewClient.onRenderProcessGone(view, null) }
        PageCalls.hanging = false
        scenario.moveToState(Lifecycle.State.RESUMED)
        rest()
        text(FAILED).assertDoesNotExist()
        shows()
        assertNotSame(view, views().single())
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun atTwiceTheTextSizeEverythingStillFits() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        start(title = "Build time per week for every part of the check")
        val zoom = views().single().settings.textZoom
        assertTrue("$zoom", zoom in 150..200)
        for (id in listOf("visual-full-chart", "visual-menu-chart")) {
            val bounds = tag(id).performScrollTo().assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue(bounds.right <= 360.dp)
            tag(id).assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        }
    }
}
