package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.activity.ComponentDialog
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.ForgeOperation
import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.GITHUB_REVERT
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.saved.KeptFilter
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class ForgeScreenTest : ComputersFixture() {
    private suspend fun TestScope.browser(
        reviewRequests: Boolean = false,
        revert: Boolean = false,
        sinceLook: Boolean = false,
        keep: Boolean = false,
        multiple: Boolean = false,
        stacks: Boolean = false,
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOfNotNull(
                    FakeMachine.project().takeIf { multiple },
                    FakeMachine.project("a/b", "Other"),
                    FakeMachine.session("s", "a/b").sessionData {
                        put("archivedAt", 1)
                        put("state", "done")
                    },
                ),
            )
        if (reviewRequests) fake.features += "review-requests"
        if (stacks) fake.features += "github-stack-merge"
        if (revert) fake.features += GITHUB_REVERT
        if (sinceLook) fake.features += "forge-since-look"
        if (keep) fake.features += "kept-filters"
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        openForgeList()
        flush()
        awaitTag("forge-rows")
        return fake
    }

    @Test
    @Config(
        qualifiers = "w412dp-h915dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun lightReviews() = runTest { reviewPictures("light") }

    @Test
    @Config(
        qualifiers = "w412dp-h915dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun darkReviews() = runTest { reviewPictures("dark") }

    private suspend fun TestScope.reviewPictures(theme: String) {
        val fake = browser()
        val pull = fake.forge.example("pullRequest").getValue("pullRequest").jsonObject
        val review = pull.getValue("reviews").jsonArray.single().jsonObject
        fake.forge.enqueue(
            "pullRequest",
            fake.forge.mergeablePull {
                put("review", JsonNull)
                putJsonArray("reviews") {
                    add(
                        review.changed {
                            put("state", "changes-requested")
                            put("body", "Please test **expired cookies** before we merge.")
                            put("cut", false)
                        }
                    )
                }
            },
        )
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("status-merge")
        fun picture(section: String) {
            val file = File("../../../proof/after-$section-$theme.png")
            checkNotNull(file.parentFile).mkdirs()
            val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
            file.outputStream().use {
                assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        }
        tag("write-MERGE").assertIsEnabled()
        tag("status-merge").assertTextContains("Ready to merge")
        picture("overview")
        tap("pull-Activity")
        flush()
        compose.waitUntil(10000) {
            compose
                .onAllNodesWithText(
                    "Please test expired cookies before we merge.",
                    substring = true,
                )
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag("thread-thread-2").assertTextContains("line 10–12", substring = true)
        tag("thread-thread-2").assertTextContains("src/login.ts", substring = true)
        tag("thread-thread-2").assertTextContains("Open")
        compose.onNodeWithText("river asked for changes", substring = true).assertExists()
        compose.onNodeWithText("What happens at expiry?", substring = true).assertExists()
        picture("activity")
        tap("pull-Overview")
        flush()
        op("write-MERGE")
        tap("method-merge")
        fake.forge.enqueue("pullRequest", fake.forge.mergeablePull { put("mergeable", "unknown") })
        tap("write-submit")
        flush()
        tag("write-submit").assertIsEnabled().assertTextContains("Try again")
        picture("checking")
        fake.forge.enqueue(
            "pullRequest",
            fake.forge.mergeablePull { put("mergeable", "conflicting") },
        )
        tap("write-submit")
        flush()
        tag("write-submit").assertIsNotEnabled()
        compose.onNodeWithText("Resolve conflicts with main", substring = true).assertExists()
        picture("conflict")
    }

    @Test
    @Config(qualifiers = "w412dp-h1000dp")
    fun reviewAndLineCommentsFoldIndependently() = runTest {
        val fake = browser()
        val page = fake.forge.example("pullRequest")
        val pull = page.getValue("pullRequest").jsonObject
        val review = pull.getValue("reviews").jsonArray.single().jsonObject
        val thread = pull.getValue("threads").jsonArray.single().jsonObject
        val comment = thread.getValue("comments").jsonArray.single().jsonObject
        val content = pull.changed {
            putJsonArray("reviews") {
                add(
                    review.changed {
                        put("body", "A".repeat(401) + " review ending")
                        put("cut", true)
                    }
                )
                add(
                    review.changed {
                        put("state", "approved")
                        put("body", "**Second opinion**")
                    }
                )
                add(review)
            }
            putJsonArray("threads") {
                add(
                    thread.changed {
                        put("resolved", true)
                        putJsonArray("comments") {
                            add(comment.changed { put("body", "Line\n".repeat(7) + "line ending") })
                        }
                    }
                )
            }
        }
        fake.forge.enqueue("pullRequest", page.changed { put("pullRequest", content) })
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("pull-Activity")
        tap("pull-Activity")
        flush()
        fun show(text: String) {
            tag("forge-detail").performScrollToNode(hasText(text, substring = true))
        }
        show("commented")
        awaitText("A".repeat(400))
        show("Review shortened on the server")
        show("approved these changes")
        awaitText("Second opinion")
        show("Second opinion")
        show("Review text unavailable")
        fun unfold(tagName: String, ending: String) {
            tag("forge-detail").performScrollToNode(hasTestTag(tagName))
            tag(tagName).assertTextContains("Show more")
            compose.onNodeWithText(ending, substring = true).assertDoesNotExist()
            tag(tagName).performSemanticsAction(SemanticsActions.OnClick)
            tag(tagName).assertTextContains("Show less")
            awaitText(ending)
            show(ending)
            tag("forge-detail").performScrollToNode(hasTestTag(tagName))
            tag(tagName)
                .assertTextContains("Show less")
                .performSemanticsAction(SemanticsActions.OnClick)
            compose.onNodeWithText(ending, substring = true).assertDoesNotExist()
        }
        val at = review.getValue("submittedAt").jsonPrimitive.long
        val login = review.getValue("author").jsonObject.getValue("login").jsonPrimitive.content
        unfold("fold-reviewed-0-$at-$login", "review ending")
        show("Resolved")
        tap("thread-thread-2")
        unfold("fold-comment/review_1/false", "line ending")
    }

    @Test
    @Config(qualifiers = "w412dp-h1000dp")
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun mergeRetriesTheReadAfterTenMinutes() = runTest {
        val fake = browser()
        openMergeablePull(fake)
        testScheduler.advanceTimeBy(600_000)
        flush()
        tag("write-MERGE").assertIsEnabled()
        tag("status-merge").assertTextContains("Ready to merge")
        op("write-MERGE")
        tap("method-merge")
        fake.failNext("forge.pullRequest", "forge_failed", "Cannot check")
        tap("write-submit")
        flush()
        tag("write-refresh").assertIsEnabled()
        tag("confirm").assertDoesNotExist()
        tap("write-refresh")
        flush()
        tag("confirm").assertExists()
        assertTrue(fake.params("forge.merge").isEmpty())
    }

    @Test
    @Config(qualifiers = "w412dp-h1000dp")
    fun unknownMergeCanBeCheckedUntilTheForgeAllowsIt() = runTest {
        val fake = browser()
        val unknown = fake.forge.mergeablePull { put("mergeable", "unknown") }
        fake.forge.enqueue("pullRequest", unknown, unknown, fake.forge.mergeablePull())
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("write-MERGE")
        tag("write-MERGE").assertIsEnabled()
        tag("status-merge").assertTextContains("Press Merge to check whether it can merge")
        op("write-MERGE")
        tap("method-merge")
        val checking = "The forge is still checking whether this can merge"
        compose.onNodeWithText(checking).assertDoesNotExist()
        tap("write-submit")
        flush()
        compose.onNodeWithText(checking).assertExists()
        tag("confirm").assertDoesNotExist()
        tag("write-submit").assertIsEnabled().assertTextContains("Try again")
        tap("write-submit")
        flush()
        tag("confirm").assertExists()
        assertTrue(fake.params("forge.merge").isEmpty())
        val reads = fake.params("forge.pullRequest")
        assertEquals(3, reads.size)
        assertTrue(reads.drop(1).all { it["refresh"] == JsonPrimitive(true) })
    }

    @Test fun overlongDelayedSearch() = runTest { overlongSearch(false) }

    @Test fun overlongKeyboardSearch() = runTest { overlongSearch(true) }

    private suspend fun TestScope.overlongSearch(keyboard: Boolean) {
        val fake = browser()
        tap("forge-ISSUES")
        flush()
        val before = fake.params("forge.issues").size
        tap("forge-search-open")
        val query = "a".repeat(257)
        tag("forge-search").performTextReplacement(query)
        if (keyboard) tag("forge-search").performImeAction()
        compose.mainClock.advanceTimeBy(450)
        flush()
        tag("forge-search").assertTextContains(query)
        compose.onNodeWithText("The edit exceeds 256 characters.").assertExists()
        assertEquals(before, fake.params("forge.issues").size)
        val valid = "a".repeat(255) + "🚀"
        tag("forge-search").performTextReplacement(valid)
        tag("forge-search").performImeAction()
        flush()
        assertEquals(
            JsonPrimitive(valid),
            fake.params("forge.issues").last().getValue("filter").jsonObject["query"],
        )
    }

    @Test
    fun searchDuringFilterEdits() = runTest {
        val fake = browser()
        tap("forge-ISSUES")
        flush()
        tap("forge-search-open")
        tag("forge-search").performTextReplacement("needle")
        openForgeFilters()
        compose.mainClock.advanceTimeBy(450)
        flush()
        assertEquals(
            JsonPrimitive("needle"),
            fake.params("forge.issues").last().getValue("filter").jsonObject["query"],
        )
        tap("author-me")
        tap("apply-filters")
        flush()
        val filter = fake.params("forge.issues").last().getValue("filter").jsonObject
        assertEquals(JsonPrimitive("@me"), filter["author"])
        assertEquals(JsonPrimitive("needle"), filter["query"])
    }

    @Test
    @Config(qualifiers = "w599dp-h900dp")
    fun searchReadRotateAndReplace() = runTest {
        val fake = browser()
        val sessions = shell.machines.value!!.single().sessions!!
        sessions.newSession.edit("old")
        tap("forge-ISSUES")
        flush()
        tap("forge-search-open")
        tag("forge-search").performTextReplacement("  needle ")
        tag("forge-search").performImeAction()
        flush()
        loaded("forge-row-41")
        assertEquals(
            JsonPrimitive("  needle "),
            fake.params("forge.issues").last().getValue("filter").jsonObject["query"],
        )
        assertControls()
        loaded("forge-row-41")
        tap("forge-row-41")
        flush()
        awaitTag("forge-title")
        tag("forge-list").assertDoesNotExist()
        tag("forge-title").assertIsFocused()
        RuntimeEnvironment.setQualifiers("w600dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("forge-title")
        tag("forge-rows").assertExists()
        assertEquals(1, fake.params("forge.issue").size)
        tag("forge-detail").performScrollToNode(hasTestTag("expand-note_0"))
        tap("expand-note_0")
        flush()
        tag("expand-note_0").assertDoesNotExist()
        tag("forge-detail").performScrollToIndex(0)
        op("forge-url")
        tap("cancel-link")
        op("forge-start")
        flush()
        tap("cancel")
        assertEquals("old", sessions.newSession.input.draft.text)
        op("forge-start")
        flush()
        tap("confirm")
        flush()
        awaitTag("start-composer")
        tag("message").assertTextContains("~~~forge-quote", substring = true)
        tag("message").performTextReplacement("edited")
        assertEquals("edited", sessions.newSession.input.draft.text)
        assertEquals(
            "a/b",
            sessions.newSession
                .choices(
                    fake.directory.snapshot.value,
                    fake.directory.snapshot.value.projectList("p"),
                )
                .project
                ?.id,
        )
        assertTrue(fake.params("sessions.start").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun desktopSearchWithDefaultStateAndOrderLeavesNoFilterChip() = runTest {
        browser(keep = true)
        val filter = ForgeFilter(query = "morning", state = "open", sort = "updated")
        compose.runOnIdle {
            app.shared[Settings.pullRequestFilters] = listOf(KeptFilter("Today", filter))
        }
        openForgeFilters()
        tap("kept-filter-0")
        flush()
        tag("forge-search").assertTextContains("morning")
        tap("forge-search-close")
        flush()
        tag("forge-filters").assertContentDescriptionEquals("Filters")
    }

    @Test
    fun oversizedSaveLeavesEarlierFiltersIntact() = runTest {
        browser(keep = true)
        val filter = ForgeFilter(labels = List(5) { "🌱".repeat(99) })
        val earlier = List(16) { KeptFilter("Work $it", filter) }
        compose.runOnIdle { app.shared[Settings.pullRequestFilters] = earlier }
        openForgeFilters()
        tap("kept-filter-0")
        flush()
        openForgeFilters()
        tag("keep-filters").performScrollTo().performClick()
        tag("field-Name").performScrollTo().performTextReplacement("Today")
        tag("save-filter").performScrollTo().performClick()
        compose.onNodeWithText("No room for these filters.").performScrollTo().assertIsDisplayed()
        assertEquals(earlier, app.shared[Settings.pullRequestFilters])
    }

    @Test
    fun keepAndApplyBeforeSearchStarts() = runTest {
        val fake = browser(keep = true)
        tap("forge-ISSUES")
        flush()
        tap("forge-search-open")
        val before = fake.params("forge.issues").size
        tag("forge-search").performTextReplacement("morning")
        tap("forge-filters")
        assertEquals(before, fake.params("forge.issues").size)
        compose.mainClock.advanceTimeBy(500)
        flush()
        tap("keep-filters")
        tag("field-Name").performTextReplacement("Today")
        tap("save-filter")
        assertEquals("morning", app.shared[Settings.issueFilters].single().filter.query)
        tap("author-me")
        tap("apply-filters")
        flush()
        tag("forge-search").assertTextContains("morning")
        val fields = fake.params("forge.issues").last().getValue("filter").jsonObject
        assertEquals(JsonPrimitive("morning"), fields["query"])
        assertEquals(JsonPrimitive("@me"), fields["author"])
    }

    @Test
    fun keptIssueFiltersFromAnotherDeviceWithAMissingLabel() = runTest {
        val fake = browser(keep = true)
        tap("forge-ISSUES")
        flush()
        openForgeFilters()
        val filter = ForgeFilter(query = "book", labels = listOf("missing"), sort = "created")
        compose.runOnIdle {
            app.shared[Settings.issueFilters] = List(20) { KeptFilter("Work $it", filter) }
        }
        tag("keep-filters").assertDoesNotExist()
        fake.forge.enqueue(
            "issues",
            fake.forge.example("issues").changed {
                put("items", JsonArray(emptyList()))
                put("next", JsonNull)
            },
        )
        tag("kept-filter-19").performScrollTo().performClick()
        flush()
        val fields = fake.params("forge.issues").last().getValue("filter").jsonObject
        assertEquals(JsonArray(listOf(JsonPrimitive("missing"))), fields["labels"])
        assertEquals(JsonPrimitive("created"), fields["sort"])
        assertEquals(JsonPrimitive("book"), fields["query"])
        tag("forge-search").assertTextContains("book")
        compose.onNodeWithText("No issues here.").assertExists()
    }

    @Test
    fun keptFilters() = runTest {
        val fake = browser(keep = true)
        openForgeFilters()
        tap("author-me")
        tap("filter-Sort-comments")
        tap("keep-filters")
        tag("field-Name").performTextReplacement("Mine")
        tap("save-filter")
        tap("filter-more-0")
        tap("rename-filter")
        tag("field-Name").performTextReplacement("Today")
        tap("save-filter")
        tag("kept-filter-0").assertTextEquals("Today")
        tap("filter-more-0")
        tap("remove-filter")
        tag("kept-filter-0").assertDoesNotExist()
        tap("undo-filter")
        tap("assignee-none")
        tap("filter-more-0")
        tap("update-filter")
        tap("clear-filters")
        tap("kept-filter-0")
        flush()
        val fields = fake.params("forge.pullRequests").last().getValue("filter").jsonObject
        assertEquals(JsonPrimitive("@me"), fields["author"])
        assertEquals(JsonPrimitive("comments"), fields["sort"])
        assertEquals(JsonPrimitive("none"), fields["assignee"])
        tap("forge-ISSUES")
        flush()
        openForgeFilters()
        tag("kept-filter-0").assertDoesNotExist()
        tag("keep-filters").assertExists()
    }

    @Test
    fun filtersSummaryAndBack() = runTest {
        val fake = browser()
        openForgeFilters()
        flush()
        tag("keep-filters").assertDoesNotExist()
        tap("author-me")
        tap("apply-filters")
        flush()
        assertEquals(
            JsonPrimitive("@me"),
            fake.params("forge.pullRequests").last().getValue("filter").jsonObject["author"],
        )
        tap("forge-RUNS")
        flush()
        tag("forge-search").assertDoesNotExist()
        loaded("forge-row-1001")
        tap("forge-row-1001")
        loaded("forge-title")
        tap("back")
        tag("forge-row-1001").assertIsFocused()
        tag("forge-filters").assertContentDescriptionEquals("Filters")
        systemBack()
        tag("home").assertExists()
    }

    @Test
    fun aScopeSurvivesRestartAndLeavesTheOldFolderPreferenceReadable() = runTest {
        val prefs = app.getSharedPreferences("scope-test", 0)
        prefs.edit().putString("chosen", "m\np").apply()
        val overview = ForgeOverview(backgroundScope, prefs)
        assertEquals(ForgeScope(), overview.selection)
        val selection = ForgeScope(setOf("m", "n"), setOf("o/a", "o/b"))
        overview.choose(selection)
        assertEquals(selection, ForgeOverview(backgroundScope, prefs).selection)
        assertEquals("m\np", prefs.getString("chosen", null))
    }

    @Test
    fun theScopeIsSharedAndTheFilterButtonWorksOnEveryTab() = runTest {
        browser()
        for (tab in listOf("PULLS", "ISSUES", "RUNS")) {
            tap("forge-$tab")
            flush()
            openForgeFilters()
            if (tab == "PULLS") {
                tag("filter-Computers-all").assertIsSelected()
                tag("filter-Repositories-all").assertIsSelected()
                tap("filter-Computers-m")
                tap("filter-Repositories-acme/widget")
            }
            tag("filter-Computers-m").assertIsSelected()
            tag("filter-Repositories-acme/widget").assertIsSelected()
            tap("apply-filters")
            tag("forge-filters").assertContentDescriptionEquals("Filters on")
            tap("forge-search-open")
            tag("forge-project-a/b").assertDoesNotExist()
            tag("forge-filters").assertIsSelected()
            tap("forge-search-close")
        }
        openForgeFilters()
        tap("clear-filters")
        tap("cancel-filters")
        tag("forge-filters").assertContentDescriptionEquals("Filters on")
        openForgeFilters()
        tap("clear-filters")
        tap("apply-filters")
        tag("forge-filters").assertContentDescriptionEquals("Filters")
    }

    @Test
    fun theSearchNarrowsTheLoadedRuns() = runTest {
        val fake = browser()
        tap("forge-RUNS")
        flush()
        loaded("forge-row-1001")
        val calls = fake.params("forge.runs").size
        tap("forge-search-open")
        tag("forge-search").assertContentDescriptionEquals("Search runs")
        tag("forge-search").performTextReplacement("no such run")
        flush()
        tag("forge-row-1001").assertDoesNotExist()
        compose.onNodeWithText("No loaded run has “no such run” in it.").assertExists()
        tag("forge-search").performTextReplacement("1001")
        flush()
        assertEquals(calls, fake.params("forge.runs").size)
        tap("forge-search-close")
        flush()
        tag("forge-row-1001").assertExists()
    }

    @Test
    fun suggestionsFollowTheChosenRepository() = runTest {
        val fake = browser(multiple = true)
        val page = fake.forge.example("pullRequests")
        val second = page.changed {
            put(
                "repository",
                page.getValue("repository").jsonObject.changed { put("name", "demo") },
            )
        }
        fake.forge.enqueue("pullRequests", second, page)
        op("forge-refresh")
        flush()
        fun labelled(name: String): JsonObject {
            val choices = fake.forge.example("choices")
            val labels = choices.getValue("labels").jsonObject
            val entry =
                labels.getValue("items").jsonArray.first().jsonObject.changed { put("name", name) }
            return choices.changed {
                put("labels", labels.changed { put("items", JsonArray(listOf(entry))) })
            }
        }
        val before = fake.params("forge.choices").size
        fake.forge.enqueue("choices", labelled("of-other"), labelled("of-demo"))
        openForgeFilters()
        tap("filter-Repositories-acme/widget")
        flush()
        tag("suggest-Label 1-0").performScrollTo().assertContentDescriptionEquals("of-other")
        val held = fake.hold("forge.choices")
        tap("cancel-filters")
        openForgeFilters()
        tap("filter-Repositories-acme/demo")
        flush()
        tag("suggest-Label 1-0").assertDoesNotExist()
        held.complete(Unit)
        flush()
        tag("suggest-Label 1-0").performScrollTo().assertContentDescriptionEquals("of-demo")
        tap("cancel-filters")
        openForgeFilters()
        flush()
        tag("suggest-Label 1-0").assertDoesNotExist()
        assertEquals(
            listOf("a/b", "p"),
            fake.params("forge.choices").drop(before).map {
                it.getValue("target").jsonObject["project"]?.jsonPrimitive?.content
            },
        )
        tap("filter-Repositories-acme/demo")
        tap("filter-Repositories-acme/widget")
        tag("filter-Repositories-acme/demo").assertIsSelected()
        tag("filter-Repositories-acme/widget").assertIsSelected()
        tap("apply-filters")
        flush()
        compose.onAllNodesWithTag("forge-row-42").assertCountEquals(2)
    }

    @Test
    fun thePagesSayPrForShort() = runTest {
        val fake = browser()
        tag("forge-PULLS").assertTextEquals("PRs")
        fake.failNext("forge.pullRequests", "not_found", "GitHub has no such pull request.")
        op("forge-refresh")
        flush()
        compose.onNodeWithText("GitHub has no such PR.").assertExists()
        repeat(2) {
            fake.forge.enqueue(
                "pullRequests",
                fake.forge.example("pullRequests").changed {
                    put("items", JsonArray(emptyList()))
                    put("next", JsonNull)
                },
            )
        }
        tap("retry-a/b")
        flush()
        compose.onNodeWithText("No PRs here.").assertExists()
        tap("forge-search-open")
        tag("forge-search").assertContentDescriptionEquals("Search PRs")
    }

    @Test
    fun firstLinkLooksUpArchivedSession() = runTest {
        val fake = browser()
        fake.forge.linked = listOf("s", "wrong")
        val row = fake.forge.example("pullRequests")["items"]!!.jsonArray.first().jsonObject
        loaded("forge-row-${row["number"]!!.jsonPrimitive.content}")
        tap("forge-row-${row["number"]!!.jsonPrimitive.content}")
        loaded("forge-title")
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("forge-linked"))
        tap("forge-linked")
        flush()
        awaitTag("conversation")
        assertEquals("s", shell.machines.value!!.single().sessions!!.selected.value)
        assertEquals(1, fake.params("sessions.get").size)
    }

    @Test
    fun anIssueShowsTheSessionsStartedFromItAndOpensThem() = runTest {
        val fake = browser()
        val answer = fake.forge.example("issue")
        val issue = answer.getValue("issue").jsonObject
        fake.forge.enqueue(
            "issue",
            answer.changed {
                put(
                    "issue",
                    issue.changed { put("startedSessions", JsonArray(listOf(JsonPrimitive("s")))) },
                )
            },
        )
        issues()
        tag("forge-detail").performScrollToNode(hasTestTag("forge-linked"))
        tap("forge-linked")
        flush()
        awaitTag("conversation")
        assertEquals("s", shell.machines.value!!.single().sessions!!.selected.value)
    }

    @Test
    fun anIssueWithoutSessionsShowsNoSessionsCard() = runTest {
        browser()
        issues()
        tag("forge-linked").assertDoesNotExist()
    }

    @Test
    fun aPullFromAForkSaysSo() = runTest {
        val fake = browser()
        val answer = fake.forge.example("pullRequest")
        val pull = answer.getValue("pullRequest").jsonObject
        fake.forge.enqueue(
            "pullRequest",
            answer.changed { put("pullRequest", pull.changed { put("fromFork", true) }) },
        )
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        flush()
        tag("forge-detail").performScrollToNode(hasText("from a fork", substring = true))
    }

    @Test
    fun aProjectWithoutARemoteIsNotAnError() = runTest {
        val fake = browser()
        tap("forge-ISSUES")
        flush()
        fake.failNext("forge.issues", "no_remote", "This repository has no remote.")
        op("forge-refresh")
        flush()
        tag("forge-add").assertExists()
        compose.onNodeWithText("no remote", substring = true).assertDoesNotExist()
        tag("retry-a/b").assertDoesNotExist()
        op("forge-refresh")
        flush()
        tag("forge-row-41").assertExists()
        tag("forge-add").assertDoesNotExist()
    }

    @Test
    fun listKeepsLastReadStateAfterDelayFailedRefreshAndDisconnect() = runTest {
        val fake = browser()
        val page = fake.forge.example("pullRequests")
        val clean = page.changed {
            putJsonArray("items") { add(fake.forge.mergeablePull().getValue("pullRequest")) }
        }
        fun ready() {
            tag("forge-row-42").assert(hasContentDescription("Ready to merge", substring = true))
        }
        fake.forge.enqueue("pullRequests", clean, clean)
        fake.forge.enqueue(
            "requested-from-me",
            page.changed {
                putJsonArray("items") {}
                put("total", 0)
            },
            buildJsonObject {},
        )
        op("forge-refresh")
        flush()
        ready()
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper())
            .idleFor(java.time.Duration.ofMinutes(10))
        flush()
        ready()
        op("forge-refresh")
        flush()
        fun incomplete() {
            tag("forge-row-42")
                .assert(
                    hasContentDescription("Review requests may be incomplete", substring = true)
                )
                .assert(!hasContentDescription("Ready to merge", substring = true))
        }
        incomplete()
        fake.failNext("forge.pullRequests", "unknown_method", "Not available")
        op("forge-refresh")
        flush()
        incomplete()
        fake.drop()
        flush()
        incomplete()
    }

    @Test
    fun offlineAndRetryKeepTheCurrentPage() = runTest {
        val fake = browser()
        tap("forge-ISSUES")
        flush()
        fake.failNext("forge.issues", "unknown_method", "Not available")
        op("forge-refresh")
        flush()
        compose.onNodeWithText("Not available").assertExists()
        tag("forge-row-41").assertExists()
        tap("retry-a/b")
        flush()
        tag("retry-a/b").assertDoesNotExist()
        fake.drop()
        flush()
        tag("forge-row-41").assertIsNotEnabled()
        fake.connect()
        flush()
        assertEquals(3, fake.params("forge.issues").size)
        op("forge-refresh")
        flush()
        tag("forge-row-41").assertIsEnabled()
        assertEquals(JsonPrimitive(true), fake.params("forge.issues").last()["refresh"])
    }

    @Test
    fun invalidRunFiltersReturnToTheirPlaceAfterADismissDrag() = runTest {
        browser()
        tap("forge-RUNS")
        flush()
        openForgeFilters()
        tag("field-Branch").performTextReplacement("release")
        tag("field-PR number").performTextReplacement("41")
        val apply = tag("apply-filters").assertIsNotEnabled()
        val before = apply.getUnclippedBoundsInRoot()
        compose.onNode(isHeading() and hasText("Filters")).performTouchInput {
            swipe(center, center + Offset(0f, 160.dp.toPx()), 300)
        }
        assertEquals(before, apply.getUnclippedBoundsInRoot())
    }

    @Test
    fun runFiltersAndPaging() = runTest {
        val fake = browser()
        tap("forge-RUNS")
        flush()
        openForgeFilters()
        tag("field-Branch").performTextReplacement("release/v1")
        tag("field-PR number").performTextReplacement("41")
        tag("apply-filters").assertIsNotEnabled()
        tag("field-Branch").performTextClearance()
        tag("field-Event").performTextReplacement("push")
        tag("filter-Status-failed").performScrollTo().performClick()
        tag("field-Actor").performScrollTo().performTextReplacement("river")
        fake.forge.enqueue(
            "runs",
            fake.forge.example("runs").changed {
                put("next", "opaque")
                put("unreadable", 2)
            },
        )
        tap("apply-filters")
        flush()
        compose.onNodeWithText("2 unreadable", substring = true).assertDoesNotExist()
        openForgeFilters()
        compose.onNodeWithText("Other: 2 unreadable").assertExists()
        tap("cancel-filters")
        tap("forge-more")
        flush()
        val calls = fake.params("forge.runs")
        assertEquals(calls[1].changed { put("cursor", "opaque") }, calls[2])
        assertEquals(
            buildJsonObject {
                put("pullRequest", 41)
                put("event", "push")
                put("actor", "river")
                put("status", "failed")
            },
            calls[1]["filter"],
        )
    }

    @Test
    fun rotationDuringPreparationKeepsTheReplacementQuestion() = runTest {
        val fake = browser()
        val form = shell.machines.value!!.single().sessions!!.newSession
        form.edit("mine")
        tap("forge-ISSUES")
        flush()
        loaded("forge-row-41")
        tap("forge-row-41")
        flush()
        val gate = fake.hold("forge.startText")
        op("forge-start")
        flush()
        compose.activityRule.scenario.recreate()
        awaitTag("forge-title")
        gate.complete(Unit)
        flush()
        compose
            .onNodeWithText("Replace the message you were writing in New session?")
            .assertExists()
        assertEquals("mine", form.input.draft.text)
        tap("confirm")
        flush()
        awaitTag("start-composer")
        assertTrue(form.input.draft.text.contains("~~~forge-quote"))
        assertEquals(1, fake.params("forge.startText").size)
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun chosenLabelShowsTheMarkAndSendsTheOriginal() = runTest {
        val fake = browser()
        val label = "left\u202Eright"
        val choices = fake.forge.example("choices")
        val labels = choices.getValue("labels").jsonObject
        val entry =
            labels.getValue("items").jsonArray.first().jsonObject.changed { put("name", label) }
        fake.forge.enqueue(
            "choices",
            choices.changed {
                put("labels", labels.changed { put("items", JsonArray(listOf(entry))) })
            },
        )
        openForgeFilters()
        flush()
        tag("field-Milestone").performScrollTo()
        tag("suggest-Label 1-0")
            .performScrollTo()
            .assertIsDisplayed()
            .performSemanticsAction(SemanticsActions.OnClick)
        tag("field-Label 1").assertTextContains(revealHidden(label).text)
        tap("apply-filters")
        flush()
        assertEquals(
            JsonArray(listOf(JsonPrimitive(label))),
            fake.params("forge.pullRequests").last().getValue("filter").jsonObject["labels"],
        )
    }

    @Test
    @Config(qualifiers = "w500dp-h1200dp")
    fun issueAndCommentsMarkProseCodeAndLinkCaptions() = runTest {
        val fake = browser()
        val mark = '\u202E'
        fake.forge.hostile =
            "body$mark\n\n~~~\ncode$mark\n~~~\n\n[visit$mark](https://example.invalid/path)"
        tap("forge-ISSUES")
        flush()
        loaded("forge-row-41")
        tap("forge-row-41")
        flush()
        fun shown(value: String) {
            val expected = revealHidden(value).text
            compose.waitUntil(10000) {
                compose
                    .onAllNodesWithText(value, substring = true)
                    .fetchSemanticsNodes()
                    .isNotEmpty() ||
                    compose
                        .onAllNodesWithText(expected, substring = true)
                        .fetchSemanticsNodes()
                        .isNotEmpty()
            }
            compose.onAllNodesWithText(value, substring = true).assertCountEquals(0)
            compose.onAllNodesWithText(expected, substring = true).onFirst().assertExists()
        }
        shown("body$mark")
        shown("code$mark")
        shown("visit$mark")
        compose
            .onAllNodesWithText(revealHidden("visit$mark").text, substring = true)
            .onFirst()
            .performTouchInput { click(percentOffset(.05f, .5f)) }
        tag("cancel-link").performClick()
        tag("forge-detail").performScrollToNode(hasTestTag("comment-note_0"))
        shown("Comment 0 body$mark")
    }

    @Test
    fun laterSummarySurvivesIncompleteRefresh() = runTest {
        val fake = browser()
        for ((tab, method, id) in
            listOf(Triple("PULLS", "pullRequests", "42"), Triple("RUNS", "runs", "1001"))) {
            if (tab == "RUNS") {
                tap("forge-RUNS")
                flush()
            }
            val page = fake.forge.example(method)
            val first = page.changed {
                put("items", JsonArray(emptyList()))
                put("next", "next")
            }
            fake.forge.enqueue(method, first, page, first, page)
            op("forge-refresh")
            flush()
            tap("forge-more")
            flush()
            loaded("forge-row-$id")
            tap("forge-row-$id")
            op("forge-refresh")
            flush()
            compose.onNodeWithText("This item is no longer in the list.").assertDoesNotExist()
            tag("forge-title").assertExists()
            tap("back")
            flush()
            loaded("forge-row-$id")
            tap("forge-row-$id")
            flush()
            fake.forge.enqueue(
                method,
                first.changed {
                    put("next", JsonNull)
                    put("total", 0)
                },
            )
            op("forge-refresh")
            flush()
            compose.onNodeWithText("This item is no longer in the list.").assertExists()
            tap("back")
        }
    }

    @Test
    fun aConnectionWithoutSessionsSaysWhyForgeIsEmpty() = runTest {
        val saved = openSavedMachine()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                listOf(
                    saved.copy(
                        addresses =
                            listOf(
                                io.github.wilsonwan.whaleshark.connection.Address("192.168.1.3", 22)
                            )
                    )
                )
            )
        shell.load()
        assertNull(shell.machines.value!!.single().sessions)
        tap("place-FORGE")
        compose.onNodeWithText("Needs access to your local network").assertIsDisplayed()
        compose.onNodeWithText("Last opened").assertDoesNotExist()
    }

    /** Markdown is read on another thread, which takes real time that no test clock covers. */
    private fun TestScope.awaitText(text: String) {
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** Presses an action of a pull request once the request before it has come back. */
    private fun TestScope.detailAction(name: String) {
        tap("pull-Activity")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            try {
                tag("forge-detail").performScrollToNode(hasTestTag(name))
                compose
                    .onAllNodes(hasTestTag(name) and isEnabled())
                    .fetchSemanticsNodes()
                    .isNotEmpty()
            } catch (_: AssertionError) {
                false
            }
        }
        detailTag(name)
    }

    private fun detailTag(name: String) {
        val tab =
            when {
                name.startsWith("pull-") -> null
                listOf("thread-", "write-REPLY-", "write-RESOLVE-", "write-UNRESOLVE-", "comment-")
                    .any(name::startsWith) -> "pull-Activity"
                name.startsWith("file-") || name.startsWith("commit-") -> "pull-Files"
                listOf("status-", "check-", "forge-linked", "watch-", "forge-fix")
                    .any(name::startsWith) -> "pull-Overview"
                else -> null
            }
        if (tab != null && compose.onAllNodesWithTag(tab).fetchSemanticsNodes().isNotEmpty()) {
            tap(tab)
            compose.waitForIdle()
        }
        tag("forge-detail").performScrollToNode(hasTestTag(name))
        tap(name)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun pullTabsLogSearchCopyAndBack() = runTest {
        val fake = browser()
        fake.forge.logSize = 50000
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        detailTag("thread-thread-2")
        tag("comment-review_1").assertDoesNotExist()
        detailTag("thread-thread-2")
        tag("forge-detail").performScrollToNode(hasTestTag("comment-review_1"))
        detailTag("pull-Files")
        tag("forge-detail").performScrollToNode(hasText("Fix login", substring = true))
        detailTag("status-checks")
        detailTag("check-0")
        flush()
        assertTrue(fake.params("forge.log").isEmpty())
        detailTag("log-2001")
        flush()
        awaitTag("log-lines")
        tag("log-query").performTextReplacement("failed")
        tag("log-search").assertIsEnabled()
        tap("log-search")
        flush()
        assertEquals(1, fake.params("forge.logSearch").size)
        awaitTag("log-next")
        tap("log-next")
        flush()
        awaitTag("line-1")
        tag("line-1").assertIsFocused()
        tap("log-copy")
        val clipboard = compose.activityRule.scenario
        clipboard.onActivity { activity ->
            val text =
                activity
                    .getSystemService(android.content.ClipboardManager::class.java)
                    .primaryClip!!
                    .getItemAt(0)
                    .text
                    .toString()
            assertTrue(text.startsWith("Output 1"))
            assertFalse(text.contains("Output 200"))
        }
        RuntimeEnvironment.setQualifiers("w800dp-h1000dp")
        compose.activityRule.scenario.recreate()
        awaitTag("log-lines")
        assertEquals(2, fake.params("forge.log").size)
        tap("back")
        awaitTag("log-2001")
        tap("back")
        awaitTag("check-0")
        systemBack()
        loaded("forge-row-42")
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun aFailedCheckShowsItsTimeItsLogEndAndRerunsFromTheCard() = runTest {
        val fake = browser()
        val result = fake.forge.example("pullRequest")
        val pull = result.getValue("pullRequest").jsonObject
        val checks = pull.getValue("checks").jsonObject
        val failing =
            checks.getValue("items").jsonArray.first().jsonObject.changed {
                put("name", "test")
                put("state", "failed")
                put("result", "failed")
                put("startedAt", 1_000)
                put("completedAt", 181_000)
            }
        val page = result.changed {
            put(
                "pullRequest",
                pull.changed {
                    put("checks", checks.changed { put("items", JsonArray(listOf(failing))) })
                },
            )
        }
        fake.forge.enqueue("pullRequest", page, page, page, page)
        val run = fake.forge.example("run")
        val failed = run.changed {
            put(
                "run",
                run.getValue("run").jsonObject.changed {
                    put("canRerun", true)
                    put("result", "failed")
                },
            )
        }
        fake.forge.enqueue("run", failed, failed, failed, failed)
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        tag("status-checks").assertTextContains("test, after 3m 00s")
        assertTrue(fake.params("forge.logEnd").isEmpty())
        detailTag("status-checks")
        flush()
        awaitTag("check-excerpt")
        tag("check-excerpt").assertTextContains("exit code 1", substring = true)
        tag("check-0").assertTextContains("3m 00s")
        assertEquals(JsonPrimitive("2001"), fake.params("forge.logEnd").single()["job"])
        tap("check-log")
        flush()
        awaitTag("log-lines")
        assertEquals(JsonPrimitive("2001"), fake.params("forge.log").single()["job"])
        tap("back")
        flush()
        tap("back")
        flush()
        awaitTag("check-rerun")
        tap("check-rerun")
        flush()
        compose.onNodeWithText("Rerun request accepted.").assertExists()
        assertEquals(JsonPrimitive(true), fake.params("forge.rerunRun").single()["failedOnly"])
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun theChecksLineSaysWhetherItIsOpen() = runTest {
        browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        tag("status-checks")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assert(SemanticsMatcher.keyIsDefined(SemanticsActions.Expand))
            .assert(SemanticsMatcher.keyNotDefined(SemanticsActions.Collapse))
        tap("status-checks")
        flush()
        tag("status-checks").assert(SemanticsMatcher.keyIsDefined(SemanticsActions.Collapse))
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun openChecksAndThreadsStayOpenAfterARefresh() = runTest {
        browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        tap("status-checks")
        flush()
        awaitTag("check-0")
        op("forge-refresh")
        flush()
        loaded("forge-title")
        tag("check-0").assertExists()
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun theFilterSheetStaysOpenWhenTheScreenTurns() = runTest {
        val fake = browser()
        openForgeFilters()
        awaitTag("filter-fields")
        tag("filter-Sort-created").performScrollTo().performClick()
        tag("field-Author").performScrollTo().performTextReplacement("alex")
        tag("field-Label 1").performScrollTo().performTextReplacement("one")
        tag("field-Label 2").performScrollTo().performTextReplacement("two")
        RuntimeEnvironment.setQualifiers("w1000dp-h599dp")
        compose.activityRule.scenario.recreate()
        awaitTag("filter-fields")
        tag("filter-Sort-created").assertIsSelected()
        tag("field-Author").assertTextContains("alex")
        tag("field-Label 1").assertTextContains("one")
        tag("field-Label 2").assertTextContains("two")
        tap("apply-filters")
        flush()
        val filter = fake.params("forge.pullRequests").last().getValue("filter").jsonObject
        assertEquals(JsonPrimitive("created"), filter["sort"])
        assertEquals(JsonPrimitive("alex"), filter["author"])
        assertEquals(
            JsonArray(listOf(JsonPrimitive("one"), JsonPrimitive("two"))),
            filter["labels"],
        )
    }

    @Test
    fun unfinishedRunFilterSurvivesRotationUntilCancelled() = runTest {
        browser()
        tap("forge-RUNS")
        flush()
        openForgeFilters()
        tag("field-PR number").performScrollTo().performTextReplacement("12x")
        compose.activityRule.scenario.recreate()
        awaitTag("filter-fields")
        tag("field-PR number").assertTextContains("12x")
        tag("apply-filters").assertIsNotEnabled()
        tap("cancel-filters")
        openForgeFilters()
        tag("field-PR number").assert(!hasText("12x"))
        tag("apply-filters").assertIsEnabled()
    }

    @Test
    @Config(qualifiers = "w900dp-h1000dp")
    fun theOpenItemComesBackAfterARestoreOnAnotherTab() = runTest {
        val fake = browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        tap("place-SESSIONS")
        flush()
        val machine = shell.machines.value!!.single()
        checkNotNull(machine.sessions).cancel()
        val fresh =
            io.github.wilsonwan.whaleshark.MachineSessions(
                fake,
                machine.entry.name,
                backgroundScope,
                machine.project,
                kotlinx.coroutines.test.StandardTestDispatcher(testScheduler),
            )
        shell.machines.value = listOf(machine.copy(sessions = fresh))
        compose.activityRule.scenario.recreate()
        flush()
        tap("place-FORGE")
        flush()
        loaded("forge-title")
    }

    @Test
    fun overlappingFilePagesStayScrollable() = runTest {
        val fake = browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        detailTag("pull-Files")
        flush()
        val page = fake.forge.example("changedFiles")
        val boundary = page.getValue("items").jsonArray.last().jsonObject
        fake.forge.enqueue(
            "changedFiles",
            page.changed { put("items", JsonArray(listOf(boundary))) },
            page.changed {
                put(
                    "items",
                    JsonArray(List(40) { i -> boundary.changed { put("path", "file-$i") } }),
                )
                put("next", JsonNull)
            },
        )
        detailTag("more-files")
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("file-39"))
        tag("forge-detail").performScrollToNode(hasTestTag("file-0"))
    }

    @Test
    @Config(qualifiers = "w420dp-h1000dp")
    fun theChangesOfAFileKeepClearOfTheEdge() = runTest {
        browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        flush()
        detailTag("pull-Files")
        flush()
        detailTag("file-0")
        flush()
        awaitTag("forge-diff")
        clearOfTheEdge("lib/a")
    }

    @Test
    @Config(qualifiers = "w420dp-h1000dp")
    fun theLogOfAJobKeepsClearOfTheEdge() = runTest {
        browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        detailTag("status-checks")
        detailTag("check-0")
        flush()
        detailTag("log-2001")
        flush()
        awaitTag("log-lines")
        clearOfTheEdge("Log for job 2001")
    }

    private fun clearOfTheEdge(title: String) {
        val bounds = compose.onNode(hasText(title, substring = true)).getUnclippedBoundsInRoot()
        assertTrue("$title starts at ${bounds.left}", bounds.left >= 16.dp)
    }

    @Test
    @Config(qualifiers = "w420dp-h1000dp")
    fun aFileIsViewedOnlyAfterItsDiffIsShown() = runTest {
        val fake = browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        flush()
        detailTag("pull-Files")
        flush()
        val held = fake.hold("forge.fileDiff")
        detailTag("file-0")
        flush()
        tap("back")
        held.complete(Unit)
        flush()
        tag("file-0-viewed").assertIsOff()
        fake.failNext("forge.fileDiff", "unavailable", "Try again")
        detailTag("file-0")
        flush()
        tap("back")
        flush()
        tag("file-0-viewed").assertIsOff()
        val result = fake.forge.example("fileDiff")
        val hidden = JsonObject(result.getValue("diff").jsonObject - "hunks")
        fake.forge.enqueue(
            "fileDiff",
            result.changed {
                put("shown", "unavailable")
                put("diff", hidden.changed { put("binary", true) })
            },
        )
        detailTag("file-0")
        flush()
        compose.onNodeWithText("GitHub does not show this file's changes.").assertExists()
        tap("back")
        flush()
        tag("file-0-viewed").assertIsOff()
        detailTag("file-0")
        flush()
        tag("diff-line-0").assertExists()
        tap("back")
        flush()
        tag("file-0-viewed").assertIsOn()
    }

    @Test
    @Config(qualifiers = "w420dp-h1000dp")
    fun lazyDiffAndUnsentPullProposal() = runTest {
        val fake = browser()
        val form = shell.machines.value!!.single().sessions!!.newSession
        form.edit("mine")
        val result = fake.forge.example("fileDiff")
        val diff = result.getValue("diff").jsonObject
        val hunk = diff.getValue("hunks").jsonArray.first().jsonObject
        val line = hunk.getValue("lines").jsonArray.first().jsonObject
        val large = hunk.changed { put("lines", JsonArray(List(19999) { line })) }
        fake.forge.enqueue(
            "fileDiff",
            result.changed { put("diff", diff.changed { put("hunks", JsonArray(listOf(large))) }) },
        )
        loaded("forge-row-42")
        tap("forge-row-42")
        flush()
        detailTag("pull-Files")
        flush()
        assertTrue(fake.params("forge.fileDiff").isEmpty())
        detailTag("file-0")
        flush()
        awaitTag("forge-diff")
        tag("forge-diff").performScrollToIndex(19999)
        compose.onNodeWithContentDescription("19999", substring = true).assertExists()
        compose
            .onAllNodesWithContentDescription("added", substring = true)
            .fetchSemanticsNodes()
            .size
            .let { assertTrue(it in 1..100) }
        tap("back")
        awaitTag("file-0")
        op("forge-start")
        flush()
        compose.activityRule.scenario.recreate()
        awaitTag("confirm")
        tap("confirm")
        flush()
        awaitTag("start-composer")
        assertTrue(form.input.draft.text.contains("~~~forge-quote"))
        assertEquals(JsonPrimitive("pullRequest"), fake.params("forge.startText").single()["kind"])
        assertTrue(fake.params("sessions.start").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    @Config(qualifiers = "w500dp-h1100dp")
    fun aTickFollowsTheBlobAndComparesFromTheTickedHead() = runTest {
        val fake = browser(sinceLook = true)
        val page = fake.forge.example("changedFiles")
        fun files(folder: String, blob: String) = page.changed {
            fun item(name: String, id: String) = buildJsonObject {
                val renamed = folder != "src"
                put("path", "$folder/$name")
                if (renamed) put("oldPath", "src/$name")
                put("change", if (renamed) "renamed" else "modified")
                put("blob", id.repeat(40))
                put("additions", 1)
                put("deletions", 0)
                put("binary", false)
            }
            put("items", JsonArray(listOf(item("a", blob), item("b", "f"))))
        }
        val pull = fake.forge.example("pullRequest")
        val detail = pull.getValue("pullRequest").jsonObject
        fun head(id: String) = pull.changed {
            put("pullRequest", detail.changed { put("headCommit", id.repeat(40)) })
        }
        fake.forge.enqueue("pullRequest", head("a"), head("b"), head("c"))
        val latest = files("lib", "e")
        fake.forge.enqueue("changedFiles", files("src", "d"), files("mid", "d"), latest, latest)
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        detailTag("pull-Files")
        flush()
        detailTag("file-0-viewed")
        detailTag("file-1-viewed")
        op("forge-refresh")
        flush()
        tag("file-0-viewed").assertIsOn()
        op("forge-refresh")
        flush()
        tag("file-1-viewed").assertIsOn()
        tag("file-0-viewed").assertIsOff()
        tag("file-0").assertTextContains("Changed since you looked")
        val diff = fake.forge.example("fileDiff")
        val recent = Json.parseToJsonElement(diff.toString().replace("hello", "recent")).jsonObject
        fake.forge.enqueue(
            "fileDiff",
            diff,
            recent,
            recent,
            diff,
            diff.changed { put("fallback", "history") },
        )
        fun line(text: String) = compose.onNodeWithText(text, substring = true)
        detailTag("file-0")
        flush()
        line("hello").assertExists()
        tap("back")
        flush()
        tag("file-0-viewed").assertIsOff()
        tag("file-0").assertTextContains("Changed since you looked")
        detailTag("file-0-new")
        flush()
        fun assertRecent() {
            assertEquals(
                JsonPrimitive("a".repeat(40)),
                fake.params("forge.fileDiff").last()["since"],
            )
            line("recent").assertExists()
            line("hello").assertDoesNotExist()
        }
        assertRecent()
        op("forge-refresh")
        flush()
        assertEquals(3, fake.params("forge.fileDiff").size)
        assertRecent()
        tap("whole-change")
        flush()
        line("hello").assertExists()
        line("recent").assertDoesNotExist()
        tap("back")
        flush()
        detailTag("file-0-new")
        flush()
        line("Showing the whole change.").assertExists()
        line("hello").assertExists()
    }

    @Test
    @Config(qualifiers = "w500dp-h1100dp")
    fun unknownBinaryStatusDoesNotPromiseText() = runTest {
        browser()
        loaded("forge-row-42")
        tap("forge-row-42")
        flush()
        detailTag("pull-Files")
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("file-0"))
        tag("file-0").assertTextContains("a")
        tag("file-0").assertTextContains("lib · from src/a")
        tag("file-0").assert(!hasText(" · Text", substring = true))
        tag("forge-detail").performScrollToNode(hasTestTag("file-1"))
        tag("file-1").assertTextContains("Binary", substring = true)
    }

    @Test
    @Config(qualifiers = "w500dp-h1200dp")
    fun marksPullFieldsJobNamesPathsAndLogOutput() = runTest {
        val fake = browser()
        val forge = fake.forge
        val control = "\u0001\u202E"
        val title = "pull$control"
        val branch = "branch$control"
        val jobName = "job$control"
        val path = "path\u2028\u202E"
        val output = "output\t\u202E"
        val pull = forge.example("pullRequest")
        val pr = pull.getValue("pullRequest").jsonObject
        forge.enqueue(
            "pullRequest",
            pull.changed {
                put(
                    "pullRequest",
                    pr.changed {
                        put("title", title)
                        put("head", branch)
                    },
                )
            },
        )
        val files = forge.example("changedFiles")
        val file = files.getValue("items").jsonArray.first().jsonObject
        forge.enqueue(
            "changedFiles",
            files.changed { put("items", JsonArray(listOf(file.changed { put("path", path) }))) },
        )
        val response = forge.example("run")
        val run = response.getValue("run").jsonObject
        val job = run.getValue("jobs").jsonArray.first().jsonObject
        val named = job.changed { put("name", jobName) }
        forge.enqueue(
            "run",
            response.changed { put("run", run.changed { put("jobs", JsonArray(listOf(named))) }) },
        )
        val page = forge.example("log")
        val line = page.getValue("lines").jsonArray.first().jsonObject
        forge.enqueue(
            "log",
            page.changed {
                put("lines", JsonArray(listOf(line.changed { put("text", output) })))
                put("total", 1)
            },
        )
        fun marked(tagName: String, original: String, expected: String) {
            val node = tag(tagName)
            node.assertTextContains(expected + "hidden character U+202E", substring = true)
            node.assert(!hasText(original, substring = true))
        }
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        marked("forge-title", title, "pull⟨U+0001⟩")
        marked("forge-title", branch, "branch⟨U+0001⟩")
        detailTag("pull-Files")
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("file-0"))
        marked("file-0", path, "path⟨U+2028⟩")
        detailTag("status-checks")
        detailTag("check-0")
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("log-2001"))
        marked("log-2001", jobName, "job⟨U+0001⟩")
        compose.onAllNodesWithText(jobName, substring = true).assertCountEquals(0)
        tap("log-2001")
        flush()
        awaitTag("line-1")
        marked("line-1", output, "output⟨U+0009⟩")
    }

    @Test
    fun allProjectsOffersMoreForEachProjectThatHasMore() = runTest {
        val fake = browser(multiple = true)
        val page = fake.forge.example("pullRequests")
        flush()
        repeat(4) { fake.forge.enqueue("pullRequests", page.changed { put("next", "later") }) }
        op("forge-refresh")
        flush()
        loaded("forge-rows")
        tag("forge-rows").performScrollToNode(hasTestTag("forge-more-p"))
        tag("forge-more-p").assertTextContains("Demo", substring = true)
        tag("forge-rows").performScrollToNode(hasTestTag("forge-more-a/b"))
        tag("forge-more-a/b").assertTextContains("Other", substring = true)
        val before = fake.params("forge.pullRequests").size
        tap("forge-more-a/b")
        flush()
        val calls = fake.params("forge.pullRequests")
        assertEquals(before + 1, calls.size)
        assertEquals(JsonPrimitive("later"), calls.last()["cursor"])
        compose.onAllNodesWithTag("forge-row-42").assertCountEquals(1)
        compose.onAllNodesWithText("acme/widget").assertCountEquals(1)
    }

    @Test
    @Config(qualifiers = "w900dp-h1000dp")
    fun anOwnWriteReadsTheListBesideAgain() = runTest {
        val fake = browser()
        fake.forge.enqueue("issue", fake.forge.example("issue"))
        issues()
        val before = fake.params("forge.issues").size
        op("write-COMMENT")
        fill("body", "First")
        tap("write-submit")
        flush()
        assertEquals(1, fake.params("forge.addComment").size)
        assertEquals(before + 1, fake.params("forge.issues").size)
    }

    @Test
    fun filteredListShowsChangesRequestedWithAndWithoutReviewerResults() = runTest {
        val fake = browser()
        val page =
            fake.forge.example("pullRequests").changed {
                putJsonArray("items") {
                    add(
                        fake.forge
                            .mergeablePull { put("review", "changes-requested") }
                            .getValue("pullRequest")
                    )
                }
            }
        fake.forge.enqueue("pullRequests", page, page)
        fake.forge.enqueue("requested-from-me", page, buildJsonObject {})
        openForgeFilters()
        tag("filter-Review-changes-requested").performScrollTo().performClick()
        tap("apply-filters")
        flush()
        tag("forge-row-42").assert(hasContentDescription("Changes asked", substring = true))
        tag("forge-row-42").assertContentDescriptionContains("Needs your review", substring = true)
        op("forge-refresh")
        flush()
        tag("forge-row-42").assert(hasContentDescription("Changes asked", substring = true))
    }

    @Test
    fun reviewPriorityFollowsItsOwnCursorAndWorksUnderRequired() = runTest {
        val fake = browser()
        val page = fake.forge.example("pullRequests")
        val row = page.getValue("items").jsonArray.first().jsonObject
        fun rows(numbers: IntRange, cursor: String?) = page.changed {
            put("items", JsonArray(numbers.map { n -> row.changed { put("number", n) } }))
            put("total", 51)
            put("next", cursor)
        }
        fake.forge.enqueue("pullRequests", rows(1..50, "main"), rows(51..51, null))
        fake.forge.enqueue("requested-from-me", rows(1..50, "reviews"), rows(51..51, null))
        op("forge-refresh")
        flush()
        tag("forge-rows").performScrollToNode(hasTestTag("forge-more"))
        tap("forge-more")
        flush()
        assertEquals(JsonPrimitive("reviews"), fake.params("forge.pullRequests").last()["cursor"])
        tag("forge-rows").performScrollToNode(hasTestTag("forge-row-51"))
        tag("forge-row-51").assertContentDescriptionContains("Needs your review", substring = true)
        fake.forge.enqueue("pullRequests", rows(51..51, null))
        fake.forge.enqueue("requested-from-me", rows(1..50, "reviews"), rows(51..51, null))
        openForgeFilters()
        tag("filter-Review-required").performScrollTo().performClick()
        tap("apply-filters")
        flush()
        tag("forge-row-51").assertContentDescriptionContains("Needs your review", substring = true)
        assertEquals(JsonPrimitive("reviews"), fake.params("forge.pullRequests").last()["cursor"])
    }

    @Test
    fun sharedRepositoryOffersSuggestionsFromOneFolder() = runTest {
        val fake = browser(multiple = true)
        openForgeFilters()
        tap("filter-Repositories-acme/widget")
        flush()
        tag("suggest-Label 1-0").assertExists()
        assertEquals(1, fake.params("forge.choices").size)
    }

    @Test
    fun requestedFilterKeepsEveryPageUnderNeedsYourReview() = runTest {
        val fake = browser()
        val page = fake.forge.example("pullRequests")
        val row = page.getValue("items").jsonArray.first().jsonObject
        fun JsonObject.clean(number: Int) = changed {
            put("state", "open")
            put("number", number)
            put("author", buildJsonObject { put("login", "alex") })
            put("mergeable", "clean")
            put("review", JsonNull)
            put(
                "checks",
                this@clean.getValue("checks").jsonObject.changed { put("summary", "passed") },
            )
        }
        fun requested(number: Int, next: String?) = page.changed {
            put("items", JsonArray(listOf(row.clean(number))))
            put("next", next)
        }
        fake.forge.enqueue("requested-from-me", requested(71, "later"), requested(72, null))
        openForgeFilters()
        tag("filter-Review-requested-from-me").performScrollTo().performClick()
        tap("apply-filters")
        flush()
        loaded("forge-row-71")
        tag("forge-row-71").assertContentDescriptionContains("Needs your review", substring = true)
        tag("forge-rows").performScrollToNode(hasTestTag("forge-more"))
        tap("forge-more")
        flush()
        loaded("forge-row-72")
        compose.onNodeWithText("Other open").assertDoesNotExist()
        compose
            .onNodeWithText("Ready to merge", substring = true, useUnmergedTree = true)
            .assertDoesNotExist()
        val detail = fake.forge.example("pullRequest")
        val pull =
            detail.getValue("pullRequest").jsonObject.clean(72).changed {
                putJsonArray("requestedReviewers") {
                    addJsonObject { put("login", fake.forge.example("account").getValue("login")) }
                }
            }
        fake.forge.enqueue("pullRequest", detail.changed { put("pullRequest", pull) })
        fake.forge.enqueue("pullRequests", requested(72, null))
        val held = fake.hold("forge.pullRequest")
        tap("forge-row-72")
        loaded("forge-title")
        tag("forge-title").assertTextContains("Checks passed")
        tag("forge-title").assertTextContains("Open")
        tag("forge-title").assert(!hasText("Ready to merge"))
        held.complete(Unit)
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("status-review"))
        tag("status-review").assertTextContains("Your review is requested")
        tag("forge-detail").performScrollToIndex(0)
        tag("forge-title").assertTextContains("Open")
        tag("forge-title").assert(!hasText("Ready to merge"))
    }

    @Test
    fun ownWritesAndRefreshReadTheListAgain() = runTest {
        val fake = browser()
        fake.forge.enqueue("issue", fake.forge.example("issue"))
        issues()
        val before = fake.params("forge.issues").size
        op("write-COMMENT")
        fill("body", "First")
        tap("write-submit")
        flush()
        assertEquals(1, fake.params("forge.addComment").size)
        tap("back")
        flush()
        assertEquals(before + 1, fake.params("forge.issues").size)
        tap("forge-PULLS")
        flush()
        op("forge-refresh")
        flush()
        val requested =
            fake.params("forge.pullRequests").last {
                it.getValue("filter").jsonObject["review"] == JsonPrimitive("requested-from-me")
            }
        assertEquals(JsonPrimitive(true), requested["refresh"])
    }

    @Test
    fun backOnTheFilterSheetKeepsTheEdits() = runTest {
        val fake = browser()
        openForgeFilters()
        flush()
        tag("filter-Sort-created").performScrollTo().performClick()
        compose.runOnUiThread {
            val dialog =
                org.robolectric.shadows.ShadowDialog.getLatestDialog()
                    as androidx.activity.ComponentDialog
            dialog.onBackPressedDispatcher.onBackPressed()
        }
        flush()
        tag("filter-fields").assertDoesNotExist()
        assertEquals(
            JsonPrimitive("created"),
            fake.params("forge.pullRequests").last().getValue("filter").jsonObject["sort"],
        )
    }

    @Test
    fun clearingTheFirstLabelLeavesTheSecondInItsField() = runTest {
        val fake = browser()
        openForgeFilters()
        flush()
        tag("field-Label 1").performScrollTo().performTextReplacement("one")
        tag("field-Label 2").performScrollTo().performTextReplacement("two")
        tag("field-Label 1").performScrollTo().performTextClearance()
        flush()
        tag("field-Label 1").assert(!hasText("two", substring = true))
        tag("field-Label 2").assertTextContains("two")
        tap("apply-filters")
        flush()
        assertEquals(
            JsonArray(listOf(JsonPrimitive("two"))),
            fake.params("forge.pullRequests").last().getValue("filter").jsonObject["labels"],
        )
    }

    private fun TestScope.issues(detail: Boolean = true) {
        tap("forge-ISSUES")
        flush()
        if (detail) {
            loaded("forge-row-41")
            tap("forge-row-41")
            flush()
        }
    }

    private fun fill(id: String, value: String) {
        tag("write-$id").performScrollTo().performTextReplacement(value)
    }

    @Test
    fun newIssueRetriesItsOwnListAfterTheOverviewLoaded() = runTest {
        val fake = browser()
        issues(false)
        loaded("forge-row-41")
        fake.failNext("forge.issues", "unavailable", "Could not load issues.")
        tap("forge-new")
        loaded("retry-LIST")
        compose.onNodeWithText("Could not load issues.").assertIsDisplayed()
        tap("retry-LIST")
        loaded("write-title")
    }

    @Test
    fun cancellingNewIssueWhileCheckingTheAccountKeepsTheOverview() = runTest {
        cancelWhileLoading(browser())
    }

    @Test
    @Config(qualifiers = "w1200dp-h800dp")
    fun cancellingNewIssueOnWideScreenKeepsTheOverview() = runTest {
        cancelWhileLoading(browser())
    }

    @Test
    @Config(qualifiers = "w1200dp-h800dp")
    fun cancellingNewIssueBesideAnIssueKeepsTheOverview() = runTest {
        cancelWhileLoading(browser(), openIssue = true)
    }

    @Test
    @Config(qualifiers = "w1200dp-h800dp")
    fun newIssueReplacesTheProjectPage() = runTest {
        val fake = browser()
        fake.failNext("forge.issues", "no_remote", "This repository has no remote.")
        issues(false)
        loaded("forge-add")
        tap("forge-add")
        loaded("projects")
        val gate = fake.hold("forge.account")
        tap("forge-new")
        flush()
        tag("loading-ACCOUNT").assertIsDisplayed()
        tag("projects").assertDoesNotExist()
        gate.complete(Unit)
        loaded("write-title")
    }

    @Test
    fun cancellingNewIssueOnAnotherComputerKeepsTheOverview() = runTest {
        val machines =
            computers(
                "a" to listOf(FakeMachine.project()),
                "b" to listOf(FakeMachine.project("other", "Other")),
            )
        openForgeList()
        flush()
        cancelWhileLoading(machines.getValue("a"), machines.getValue("b"))
    }

    private fun TestScope.cancelWhileLoading(
        fake: FakeMachine,
        other: FakeMachine? = null,
        openIssue: Boolean = false,
    ) {
        val page = fake.forge.example("issues")
        val row = page.getValue("items").jsonArray.first().jsonObject
        fake.forge.enqueue(
            "issues",
            page.changed {
                put("items", JsonArray((1..50).map { n -> row.changed { put("number", n) } }))
                put("total", 50)
                put("next", JsonNull)
            },
        )
        issues(false)
        if (openIssue) {
            tag("forge-rows").performScrollToNode(hasTestTag("forge-row-1"))
            tap("forge-row-1")
            loaded("forge-title")
        }
        tag("forge-rows").performScrollToNode(hasTestTag("forge-row-45"))
        tag("forge-row-45").assertIsDisplayed()
        val gate = (other ?: fake).hold("forge.account")
        tap("forge-new")
        if (other != null) tap("forge-project-other")
        loaded("loading-ACCOUNT")
        tap("cancel-create")
        gate.complete(Unit)
        flush()
        tag("forge-row-45").assertIsDisplayed()
        tag("write-title").assertDoesNotExist()
    }

    @Test
    fun newIssueWithMetadataPreviewAndBothWarnings() = runTest {
        val fake = browser()
        issues(false)
        val hidden = "\u202E"
        val reply =
            fake.forge.example("createIssue").changed {
                put("metadataFailed", "Labels$hidden failed")
                put("parentFailed", "Parent$hidden failed")
            }
        fake.forge.enqueue("createIssue", reply)
        fake.failNext("forge.issue", "not_found", "Unavailable")
        op("write-CREATE")
        loaded("write-title")
        tag("write-submit").assertIsNotEnabled()
        fill("title", "  Title$hidden  ")
        tag("write-title").assertTextContains(revealHidden("  Title$hidden  ").text)
        fill("body", "**Details**")
        tap("write-preview")
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("Details").fetchSemanticsNodes().isNotEmpty()
        }
        tap("write-text")
        tag("write-body").assertTextContains("**Details**")
        tag("write-self").performScrollTo().performClick()
        fill("find-LABELS", "new$hidden")
        tag("exact-LABELS").performScrollTo().performClick()
        fill("milestone", "9")
        fill("number", "12")
        compose.activityRule.scenario.recreate()
        awaitTag("write-submit")
        tag("write-body").assertTextContains("**Details**")
        tap("write-submit")
        flush()
        val params = fake.params("forge.createIssue").single()
        assertEquals(JsonPrimitive("Title$hidden"), params["title"])
        assertEquals(JsonArray(listOf(JsonPrimitive("octocat"))), params["assignees"])
        assertEquals(JsonArray(listOf(JsonPrimitive("new$hidden"))), params["labels"])
        assertEquals(JsonPrimitive(9), params["milestone"])
        assertEquals(JsonPrimitive(12), params["parent"])
        for (value in listOf("Labels", "Parent")) compose
            .onNodeWithText(revealHidden("$value$hidden failed").text, substring = true)
            .assertExists()
        tag("write-refresh").assertExists()
        tap("write-refresh")
        flush()
        assertEquals(1, fake.params("forge.createIssue").size)
    }

    @Test
    fun commentCloseDuplicatePartialAndReopen() = runTest {
        val fake = browser()
        fake.forge.enqueue("issue", fake.forge.example("issue"))
        issues()
        val footer = "Whaleshark adds a line saying this was sent from Whaleshark."
        op("write-COMMENT")
        compose.onNodeWithText(footer).assertExists()
        fill("body", "<sub>Sent from Whaleshark</sub>")
        tag("write-submit").assertIsNotEnabled()
        fill("body", "First")
        assertControls()
        tap("write-submit")
        flush()
        assertEquals(JsonPrimitive("First"), fake.params("forge.addComment").single()["body"])
        op("write-CLOSE")
        compose.onNodeWithText(footer).assertExists()
        fill("body", "Once\u202E")
        tag("write-duplicate").performScrollTo().performClick()
        tag("write-submit").assertIsNotEnabled()
        fill("number", "41")
        tag("write-submit").assertIsNotEnabled()
        fill("number", "12")
        tap("write-submit")
        compose.onNodeWithText("Close issue #41?", substring = true).assertExists()
        compose
            .onNode(
                hasAnyAncestor(hasTestTag("write-question")) and
                    hasText(revealHidden("Once\u202E").text, substring = true)
            )
            .assertExists()
        tap("cancel")
        assertTrue(fake.params("forge.setIssueState").isEmpty())
        tap("write-submit")
        fake.failNext("forge.setIssueState", "forge_no_permission", "Commented. Refused\u202E")
        tap("confirm")
        flush()
        compose
            .onNodeWithText(revealHidden("Commented. Refused\u202E").text, substring = true)
            .assertExists()
        tag("write-body").assertTextContains("")
        tap("write-submit")
        tap("confirm")
        flush()
        assertFalse("comment" in fake.params("forge.setIssueState").last())
        op("write-REOPEN")
        flush()
        assertEquals(JsonPrimitive("open"), fake.params("forge.setIssueState").last()["state"])
        assertEquals(1, fake.params("forge.addComment").size)
    }

    @Test
    fun incompleteSetsRequireDeliberateReplacementAndClears() = runTest {
        val fake = browser()
        val page = fake.forge.example("issue")
        val incomplete = page.changed {
            put(
                "issue",
                page.getValue("issue").jsonObject.changed {
                    put("labelsMore", true)
                    put("assigneesMore", true)
                },
            )
        }
        fake.forge.enqueue("issue", incomplete, incomplete, incomplete)
        issues()
        for (field in listOf("LABELS", "ASSIGNEES", "MILESTONE")) {
            op("write-$field")
            flush()
            if (field != "MILESTONE") {
                tag("write-submit").assertIsNotEnabled()
                tag("remove-$field-0").assertDoesNotExist()
            }
            tag("clear-$field").performScrollTo().performClick()
            tap("write-submit")
            flush()
        }
        assertEquals(JsonArray(emptyList()), fake.params("forge.setLabels").single()["labels"])
        assertEquals(
            JsonArray(emptyList()),
            fake.params("forge.setAssignees").single()["assignees"],
        )
        assertEquals(JsonNull, fake.params("forge.setMilestone").single()["milestone"])
    }

    @Test
    fun editLongTitleCutBodyAndPermissions() = runTest {
        val fake = browser()
        val page = fake.forge.example("issue")
        val issue = page.getValue("issue").jsonObject
        val original = "t".repeat(300)
        fake.forge.enqueue(
            "issue",
            page.changed {
                put(
                    "issue",
                    issue.changed {
                        put("title", original)
                        put("cut", true)
                    },
                )
            },
            page.changed {
                put(
                    "issue",
                    issue.changed {
                        put(
                            "viewer",
                            buildJsonObject {
                                put("canEdit", false)
                                put("canComment", false)
                            },
                        )
                    },
                )
            },
        )
        issues()
        op("write-EDIT")
        tag("write-title").assertTextContains(original)
        tag("write-body").assertDoesNotExist()
        tag("write-submit").assertIsNotEnabled()
        fill("title", "t".repeat(257))
        tag("write-title").assertTextContains(original)
        fill("title", "changed")
        tap("write-dismiss")
        op("write-EDIT")
        tag("write-title").assertTextContains("changed")
        tap("write-submit")
        flush()
        assertFalse("body" in fake.params("forge.editIssue").single())
        tag("write-EDIT").assertDoesNotExist()
        tag("write-COMMENT").assertDoesNotExist()
        op("write-CLOSE")
        tag("write-body").assertDoesNotExist()
    }

    @Test
    fun searchAndRemoveChildWithDismissal() = runTest {
        val fake = browser()
        issues()
        op("write-ADD")
        fill("number", "41")
        tag("write-submit").assertIsNotEnabled()
        fill("search", "q".repeat(256))
        tag("find-issue").performScrollTo().performClick()
        flush()
        tag("choose-41").assertDoesNotExist()
        tag("choose-42").performScrollTo().performClick()
        tap("write-submit")
        flush()
        assertEquals(JsonPrimitive(42), fake.params("forge.addSubIssue").single()["child"])
        op("write-remove-42")
        compose
            .onNodeWithText(
                "Remove #42 from the sub-issues of #41? This removes the link and leaves #42's state unchanged."
            )
            .assertExists()
        tap("cancel")
        assertTrue(fake.params("forge.removeSubIssue").isEmpty())
        op("write-remove-42")
        tap("confirm")
        flush()
        assertEquals(JsonPrimitive(42), fake.params("forge.removeSubIssue").single()["child"])
    }

    @Test
    fun forkRunShowsTheFilesBeforeSendingTheShownCommit() = runTest {
        val fake = browser()
        val page = fake.forge.example("run")
        val run = page.getValue("run").jsonObject
        val held = run.changed {
            putJsonArray("pullRequests") {}
            put("status", "completed")
            put("result", "needs-action")
            put("canCancel", false)
            putJsonObject("approval") {
                put("login", "bay")
                put("fork", "bay/widget")
                put("number", 42)
                putJsonArray("files") { add(".github/workflows/build.yml") }
            }
        }
        fake.forge.enqueue("run", page.changed { put("run", held) }, page)
        tap("forge-RUNS")
        flush()
        loaded("forge-row-1001")
        tap("forge-row-1001")
        flush()
        compose.onNodeWithText("#42").assertExists()
        op("write-APPROVE_RUN")
        for (word in listOf("@bay", "bay/widget", ".github/workflows/build.yml", "minutes")) compose
            .onNodeWithText(word, substring = true)
            .assertExists()
        assertTrue(fake.params("forge.approveRun").isEmpty())
        tap("confirm")
        flush()
        assertEquals(run["headCommit"], fake.params("forge.approveRun").single()["headCommit"])
        tag("write-APPROVE_RUN").assertDoesNotExist()
    }

    @Test
    fun cancellationAndRerunsShowAcceptanceForUnchangedSummary() = runTest {
        val fake = browser()
        val page = fake.forge.example("run")
        val run = page.getValue("run").jsonObject
        val failed = page.changed {
            put(
                "run",
                run.changed {
                    put("canCancel", false)
                    put("canRerun", true)
                    put("result", "failed")
                },
            )
        }
        fake.forge.enqueue(
            "run",
            page.changed { put("run", run.changed { put("workflow", "Build\u202E") }) },
            failed,
            failed,
            failed,
        )
        tap("forge-RUNS")
        flush()
        loaded("forge-row-1001")
        tap("forge-row-1001")
        flush()
        tag("write-ALL").assertDoesNotExist()
        op("write-CANCEL")
        compose.onNodeWithText("Cancel run #56?", substring = true).assertExists()
        compose
            .onNodeWithText(revealHidden("Build\u202E · Attempt 2").text, substring = true)
            .assertExists()
        tap("cancel")
        assertTrue(fake.params("forge.cancelRun").isEmpty())
        op("write-CANCEL")
        tap("confirm")
        flush()
        assertEquals(JsonPrimitive("1001"), fake.params("forge.cancelRun").single()["run"])
        tag("write-CANCEL").assertDoesNotExist()
        for (action in listOf("ALL", "FAILED")) {
            tap("write-$action")
            flush()
            compose.onNodeWithText("Rerun request accepted.").assertExists()
            assertEquals(
                JsonPrimitive(action == "FAILED"),
                fake.params("forge.rerunRun").last()["failedOnly"],
            )
        }
    }

    @Test
    fun markedDestinationsSuggestionsSelectionsAndRelatedIssues() = runTest {
        val fake = browser()
        val mark = "\u202E"
        fun String.marked() = revealHidden(this).text
        val account = fake.forge.example("account").changed { put("login", "me$mark") }
        val issues = fake.forge.example("issues")
        val repository =
            issues.getValue("repository").jsonObject.changed {
                put("owner", "org$mark")
                put("name", "repo$mark")
            }
        val page = issues.changed { put("repository", repository) }
        val choices = fake.forge.example("choices")
        fake.forge.enqueue(
            "choices",
            choices.changed {
                for ((field, key) in
                    mapOf("labels" to "name", "assignable" to "login", "milestones" to "title")) {
                    val part = choices.getValue(field).jsonObject
                    val row =
                        part.getValue("items").jsonArray.first().jsonObject.changed {
                            put(key, field + mark)
                        }
                    put(
                        field,
                        part.changed {
                            put("items", JsonArray(listOf(row)))
                            put("more", true)
                        },
                    )
                }
            },
        )
        issues(false)
        fake.forge.enqueue("account", account, account)
        fake.forge.enqueue("issues", page, page, page)
        op("forge-refresh")
        flush()
        op("write-CREATE")
        loaded("write-title")
        flush()
        compose
            .onNode(
                hasAnyAncestor(hasTestTag("write-fields")) and
                    hasText("org$mark/repo$mark · me$mark".marked(), substring = true)
            )
            .assertExists()
        for ((field, name) in mapOf("LABELS" to "labels", "ASSIGNEES" to "assignable")) {
            val label = (name + mark).marked()
            tag("choose-$field-0").performScrollTo().assertTextContains(label).performClick()
            tag("remove-$field-0").assertTextContains(label, substring = true)
            compose
                .onNodeWithText("More ${field.lowercase()} available.", substring = true)
                .assertExists()
        }
        tag("milestone-2")
            .performScrollTo()
            .assertTextContains("milestones$mark".marked(), substring = true)
            .performClick()
        compose.onNodeWithText("More milestones available.", substring = true).assertExists()
        tag("find-issue").performScrollTo().performClick()
        flush()
        tag("choose-41").assertExists()
        tap("write-dismiss")
        assertTrue(fake.params("forge.createIssue").isEmpty())
    }

    @Test
    fun pausedWriteChecksTheSameForegroundAndVersionOnTheWorker() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project("project")))
        fake.connect()
        flush()
        val worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        val sessions =
            MachineSessions(
                fake,
                "work",
                backgroundScope,
                kotlinx.coroutines.flow.MutableStateFlow(null),
                worker,
            )
        sessions.forge.open(
            "project",
            io.github.wilsonwan.whaleshark.protocol.ForgeTab.ISSUES,
            "41",
        )
        flush()
        val store = sessions.forge.store!!
        var unlocked = true
        store.foreground { unlocked }
        store.begin(io.github.wilsonwan.whaleshark.forge.ForgeOperation.CLOSE, store.state.value)
        val draft = store.state.value.form!!
        store.submit(draft)
        worker.paused = true
        store.confirm(store.state.value.question!!)
        flush()
        unlocked = false
        worker.resume()
        flush()
        assertTrue(fake.params("forge.setIssueState").isEmpty())
        assertEquals("Nothing was sent.", store.state.value.notice)
        unlocked = true
        store.submit(draft)
        val old = store.state.value.question!!
        store.update(draft, draft.copy(reason = "not-planned"))
        assertNull(store.state.value.question)
        store.confirm(old)
        flush()
        assertTrue(fake.params("forge.setIssueState").isEmpty())
        sessions.cancel()
    }

    private fun TestScope.fillDraftSlots() {
        issues()
        val store = shell.machines.value!!.single().sessions!!.forge.store!!
        for (i in 1..32) {
            store.open(i.toString())
            flush()
            store.begin(
                io.github.wilsonwan.whaleshark.forge.ForgeOperation.COMMENT,
                store.state.value,
            )
            val form = store.state.value.form!!
            store.update(form, form.copy(body = "Draft $i"))
            store.cancelForm()
        }
    }

    @Test
    fun newIssueOffersToFreeADraftSlot() = runTest {
        browser()
        fillDraftSlots()
        tap("back")
        loaded("forge-new")
        tap("forge-new")
        flush()
        compose.onNodeWithText("All 32 draft slots are in use").assertIsDisplayed()
        tap("discard-0")
        loaded("forge-new")
        tap("forge-new")
        loaded("write-title")
    }

    @Test
    fun screenBoundsDraftSlotsAndLeavesInterveningTextAlone() = runTest {
        val fake = browser()
        fillDraftSlots()
        op("write-EDIT")
        compose.onNodeWithText("All 32 draft slots are in use").assertExists()
        tag("write-back").assertTextContains("Cancel")
        tap("write-back")
        tag("discard-0").assertDoesNotExist()
        op("write-EDIT")
        tap("discard-0")
        op("write-COMMENT")
        tag("write-body").assertTextContains("Draft 32")
        val gate = fake.hold("forge.addComment")
        tap("write-submit")
        flush()
        tag("write-submit").assertIsNotEnabled()
        compose
            .onNodeWithText("Sending…")
            .assert(
                SemanticsMatcher.expectValue(
                    androidx.compose.ui.semantics.SemanticsProperties.LiveRegion,
                    androidx.compose.ui.semantics.LiveRegionMode.Polite,
                )
            )
        fill("body", "later")
        gate.complete(Unit)
        flush()
        tag("write-body").assertTextContains("later")
        assertEquals(1, fake.params("forge.addComment").size)
    }

    @Test
    fun consecutiveChangesBeforeRecompositionSubmitLatestText() = runTest {
        val fake = browser()
        issues()
        op("write-COMMENT")
        val set =
            tag("write-body")
                .fetchSemanticsNode()
                .config[androidx.compose.ui.semantics.SemanticsActions.SetText]
                .action!!
        compose.runOnIdle {
            assertTrue(set(androidx.compose.ui.text.AnnotatedString("one")))
            assertTrue(set(androidx.compose.ui.text.AnnotatedString("one two")))
        }
        tap("write-submit")
        flush()
        assertEquals(JsonPrimitive("one two"), fake.params("forge.addComment").single()["body"])
    }

    @Test
    fun editorShowsFailedRefreshAndRetry() = runTest {
        val fake = browser()
        issues()
        op("write-COMMENT")
        fill("body", "Keep")
        fake.failNext("forge.issue", "not_found", "Missing issue")
        op("forge-refresh")
        flush()
        tag("write-submit").assertIsNotEnabled()
        compose.onNodeWithText("not_found", substring = true).assertExists()
        compose.onNodeWithText("Missing issue", substring = true).assertExists()
        tap("write-refresh")
        flush()
        tag("write-submit").assertIsEnabled()
    }

    @Test
    fun completedIgnoresRejectedDuplicateNumber() = runTest {
        val fake = browser()
        issues()
        op("write-CLOSE")
        tag("write-duplicate").performScrollTo().performClick()
        fill("number", "12345678901")
        tag("write-submit").assertIsNotEnabled()
        tag("write-completed").performScrollTo().performClick()
        tag("write-submit").assertIsEnabled()
        tap("write-submit")
        tap("confirm")
        flush()
        assertFalse("duplicateOf" in fake.params("forge.setIssueState").single())
    }

    @Test
    fun lockAndScreenOffRetireConfirmation() = runTest {
        val fake = browser()
        issues()
        op("write-CLOSE")
        val lock =
            org.robolectric.Shadows.shadowOf(
                compose.activity.getSystemService(android.app.KeyguardManager::class.java)
            )
        lock.setIsDeviceLocked(true)
        tap("write-submit")
        tag("write-question").assertDoesNotExist()
        lock.setIsDeviceLocked(false)
        lock.setKeyguardLocked(true)
        tap("write-submit")
        tag("write-question").assertDoesNotExist()
        lock.setKeyguardLocked(false)
        tap("write-submit")
        tag("write-question").assertExists()
        lock.setIsDeviceLocked(true)
        compose.activity.sendBroadcast(
            android.content.Intent(android.content.Intent.ACTION_SCREEN_OFF)
        )
        compose.waitForIdle()
        tag("write-question").assertDoesNotExist()
        lock.setIsDeviceLocked(false)
        flush()
        assertTrue(fake.params("forge.setIssueState").isEmpty())
    }

    @Test
    fun dismissAndCancelLeaveCloseUnsentAndRestoreFocus() = runTest {
        val fake = browser()
        issues()
        op("write-CLOSE")
        tap("write-submit")
        tag("write-submit").assertIsNotEnabled()
        tap("cancel")
        tag("write-question").assertDoesNotExist()
        tap("write-submit")
        tag("write-question").assertExists()
        compose.runOnUiThread {
            val dialog =
                org.robolectric.shadows.ShadowDialog.getLatestDialog()
                    as androidx.activity.ComponentDialog
            dialog.onBackPressedDispatcher.onBackPressed()
        }
        tag("write-question").assertDoesNotExist()
        tap("write-dismiss")
        compose.waitForIdle()
        tag("menu-Issue #41").assertIsFocused()
        flush()
        assertTrue(fake.params("forge.setIssueState").isEmpty())
    }

    @Test
    fun rejectedInputAndRemainingSpaceAreAnnounced() = runTest {
        browser()
        issues(false)
        op("write-CREATE")
        loaded("write-title")
        fill("title", "Valid")
        fill("title", "W".repeat(256))
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        tag("write-title").performSemanticsAction(
            androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult
        ) {
            assertTrue(it(layouts))
        }
        assertEquals(1, layouts.single().lineCount)
        fill("title", "Valid")
        compose.onNodeWithText("251 characters remaining").assertExists()
        fill("title", "bad\u2028title")
        tag("write-title").assertTextContains("Valid")
        compose.onNodeWithText("Use one line.").assertExists()
        tag("write-submit").assertIsNotEnabled()
        fill("title", "New")
        fill("body", "bad\u0000text")
        compose.onNodeWithText("Remove NUL characters.").assertExists()
        tag("write-submit").assertIsNotEnabled()
    }

    @Test
    fun cutRefreshBlocksComparisonWithChangedBody() = runTest {
        val fake = browser()
        val page = fake.forge.example("issue")
        fake.forge.enqueue(
            "issue",
            page.changed {
                put("issue", page.getValue("issue").jsonObject.changed { put("cut", false) })
            },
        )
        issues()
        op("write-EDIT")
        fill("body", "Changed")
        op("forge-refresh")
        flush()
        tag("write-compare").assertIsNotEnabled()
        tag("write-submit").assertIsNotEnabled()
    }

    @Test
    fun inactiveAndPausedScreensCannotConfirm() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.connect()
        flush()
        val actions =
            io.github.wilsonwan.whaleshark.sessions.SessionActions(
                fake,
                { "desk" },
                backgroundScope,
                StandardTestDispatcher(testScheduler),
            )
        val store =
            io.github.wilsonwan.whaleshark.forge.ForgeStore(
                fake,
                actions,
                backgroundScope,
                "p",
                io.github.wilsonwan.whaleshark.protocol.ForgeTab.ISSUES,
                "41",
            )
        flush()
        var active = false
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    ForgeActions(store, store.state.collectAsState().value) { active }
                }
            }
        }
        compose.runOnUiThread {
            store.begin(
                io.github.wilsonwan.whaleshark.forge.ForgeOperation.CLOSE,
                store.state.value,
            )
        }
        compose.waitForIdle()
        tap("write-submit")
        tag("write-question").assertDoesNotExist()
        active = true
        tap("write-submit")
        tag("write-question").assertExists()
        val old = store.state.value.question!!
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.STARTED)
        assertNull(store.state.value.question)
        store.confirm(old)
        store.submit(store.state.value.form!!)
        assertNull(store.state.value.question)
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        flush()
        assertTrue(fake.params("forge.setIssueState").isEmpty())
    }

    @Test
    fun refreshedPermissionDisablesAnOpenEditor() = runTest {
        val fake = browser()
        val page = fake.forge.example("issue")
        val issue = page.getValue("issue").jsonObject
        fake.forge.enqueue(
            "issue",
            page,
            page.changed {
                put(
                    "issue",
                    issue.changed {
                        put(
                            "viewer",
                            issue.getValue("viewer").jsonObject.changed { put("canEdit", false) },
                        )
                    },
                )
            },
        )
        issues()
        op("write-EDIT")
        fill("title", "Changed")
        tag("write-submit").assertIsEnabled()
        op("forge-refresh")
        flush()
        tag("write-submit").assertIsNotEnabled()
        tag("write-title").assertTextContains("Changed")
        assertTrue(fake.params("forge.editIssue").isEmpty())
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun revertUsesOneFormAndOpensTheDraft() = runTest {
        val fake = browser(revert = true)
        val result = fake.forge.example("pullRequest")
        val pull = result.getValue("pullRequest").jsonObject
        val merged = pull.changed {
            put("state", "merged")
            put("viewer", pull.getValue("viewer").jsonObject.changed { put("canRevert", true) })
        }
        val created = pull.changed {
            put("number", 43)
            put("title", "Undo")
        }
        fake.forge.enqueue(
            "pullRequest",
            result.changed { put("pullRequest", merged) },
            result.changed { put("pullRequest", created) },
        )
        fake.forge.enqueue("revertPullRequest", fake.forge.example("revertPullRequest"))
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
        op("write-REVERT")
        tag("write-body").assertTextContains("Reverts #42.")
        fill("title", "Undo")
        tag("write-draft").performScrollTo().performClick()
        val gate = fake.hold("forge.revertPullRequest")
        tap("write-submit")
        flush()
        tag("write-title").assertIsNotEnabled()
        tag("write-body").assertIsNotEnabled()
        tag("write-draft").assertIsNotEnabled()
        tag("write-dismiss").assertIsNotEnabled()
        gate.complete(Unit)
        flush()
        val sent = fake.params("forge.revertPullRequest").single()
        assertEquals(JsonPrimitive(true), sent["draft"])
        assertEquals(JsonPrimitive("Undo"), sent["title"])
        assertEquals(JsonPrimitive(43), fake.params("forge.pullRequest").last()["number"])
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun chainOpensAPullOutsideTheListAndNamesTheBaseInMerge() = runTest {
        val fake = browser()
        val page = fake.forge.example("pullRequests")
        fake.forge.enqueue("pullRequests", page)
        op("forge-refresh")
        flush()
        pullScreen(fake, chain = true)
        tag("forge-title").assertTextContains("Open")
        tag("merge-stack").assertDoesNotExist()
        tag("chain-42").assertTextContains("#42 Layout · open · Here")
        tag("write-MERGE").assertIsEnabled().assertTextContains("Merge into main · Base PR #41")
        val result = fake.forge.example("pullRequest")
        val grid =
            result.getValue("pullRequest").jsonObject.changed {
                put("number", 41)
                put("title", "Grid")
                put("state", "merged")
            }
        fake.forge.enqueue("pullRequest", result.changed { put("pullRequest", grid) })
        tap("chain-41")
        flush()
        assertEquals(JsonPrimitive(41), fake.params("forge.pullRequest").last()["number"])
        tag("forge-title").assertTextContains("Grid")
        tag("chain-42").assertDoesNotExist()
        val warning = compose.onNodeWithText("This item is no longer in the list.")
        warning.assertDoesNotExist()
        val withGrid = page.changed { put("items", JsonArray(listOf(grid))) }
        fake.forge.enqueue("pullRequests", withGrid, page)
        op("forge-refresh")
        flush()
        warning.assertDoesNotExist()
        op("forge-refresh")
        flush()
        warning.assertExists()
    }

    private fun TestScope.openMergeablePull(fake: FakeMachine) {
        fake.forge.enqueue("pullRequest", fake.forge.mergeablePull())
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("write-MERGE")
    }

    private fun TestScope.pullScreen(
        fake: FakeMachine,
        canReview: Boolean = false,
        chain: Boolean = false,
    ) {
        val result = fake.forge.example("pullRequest")
        val pull = result.getValue("pullRequest").jsonObject
        fake.forge.enqueue(
            "pullRequest",
            result.changed {
                put(
                    "pullRequest",
                    pull.changed {
                        put("state", "open")
                        put("mergeable", if (chain) "clean" else "behind")
                        if (chain)
                            putJsonArray("chain") {
                                for (n in 41..42) addJsonObject {
                                    put("number", n)
                                    put("title", if (n == 41) "Grid" else "Layout")
                                    put("state", if (n == 41) "draft" else "open")
                                }
                            }
                        if ("review-requests" in fake.features)
                            putJsonObject("author") { put("login", "fern") }
                        put(
                            "viewer",
                            pull.getValue("viewer").jsonObject.changed {
                                put("canReview", canReview)
                                put("canRequestReviews", "review-requests" in fake.features)
                            },
                        )
                    },
                )
            },
        )
        loaded("forge-row-42")
        tap("forge-row-42")
        loaded("forge-title")
    }

    @Test
    fun mergeTheFirstTwoAndShowWhereItStopped() = runTest {
        val fake = browser(stacks = true)
        pullScreen(fake, chain = true)
        fake.forge.enqueue("mergeStack", fake.forge.example("mergeStack"))
        tap("merge-stack")
        loaded("stack-confirm")
        tag("stack-layer-43").assertTextContains("Leave open", substring = true)
        tap("stack-cancel")
        flush()
        assertTrue(fake.params("forge.mergeStack").isEmpty())
        tap("merge-stack")
        loaded("stack-confirm")
        compose.runOnUiThread {
            val dialog = ShadowDialog.getLatestDialog() as ComponentDialog
            dialog.onBackPressedDispatcher.onBackPressed()
        }
        flush()
        assertTrue(fake.params("forge.mergeStack").isEmpty())
        tap("merge-stack")
        loaded("stack-confirm")
        val held = fake.stall("forge.mergeStack")
        tap("stack-confirm")
        flush()
        tag("stack-running").assertExists()
        tag("stack-confirm").assertDoesNotExist()
        held.complete(Unit)
        loaded("stack-refresh")
        tag("stack-step-1").assertTextContains("Change base · Completed", substring = true)
        tag("stack-step-2").assertTextContains("Checks failed.", substring = true)
        tag("stack-step-3").assertTextContains("Not attempted", substring = true)
        val sent = fake.params("forge.mergeStack").single()
        assertEquals(fake.forge.example("previewStackMerge")["layers"], sent["layers"])
        tap("stack-refresh")
        flush()
        assertEquals(JsonPrimitive(true), fake.params("forge.pullRequest").last()["refresh"])
        assertEquals(1, fake.params("forge.mergeStack").size)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun pullReviewRangeTouchAccessibilityRotationAndLeaving() = runTest {
        val fake = browser()
        pullScreen(fake, true)
        val result = fake.forge.example("fileDiff")
        fake.forge.enqueue(
            "fileDiff",
            result.changed {
                put(
                    "diff",
                    result.getValue("diff").jsonObject.changed {
                        put(
                            "hunks",
                            Json.parseToJsonElement(
                                """[{"oldStart":4,"newStart":20,"lines":[{"kind":"context","text":"first"},{"kind":"context","text":"second"}]}]"""
                            ),
                        )
                    },
                )
            },
        )
        detailTag("pull-Files")
        flush()
        detailTag("file-0")
        flush()
        awaitTag("diff-line-0")
        tag("diff-line-0").performTouchInput { longClick() }
        awaitTag("side-old-0")
        tap("side-old-0")
        tag("diff-line-1").performTouchInput { longClick() }
        tag("forge-announcement").assertTextContains("lib/a · old · lines 4–5")
        tag("diff-line-0")
            .fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsActions.CustomActions]
            .let { actions ->
                assertTrue(actions.single { it.label == "Select new line 20" }.action())
            }
        tag("diff-line-1")
            .fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsActions.CustomActions]
            .let { actions ->
                assertTrue(actions.single { it.label == "End range at new line 21" }.action())
            }
        tag("forge-announcement").assertTextContains("lib/a · new · lines 20–21")
        op("write-LINE")
        fill("body", "<script>bad</script> ![alt](https://example.invalid)")
        tap("write-preview")
        tap("write-text")
        tap("pend-line")
        assertTrue(fake.params("forge.lineComment").isEmpty())
        op("write-REVIEW")
        tag("event-approve").assertExists()
        tap("event-request-changes")
        fill("pending-0", "Please fix")
        fill("body", "See line")
        compose.activityRule.scenario.recreate()
        awaitTag("write-pending-0")
        tag("write-pending-0").assertTextContains("Please fix")
        tap("write-dismiss")
        tap("back")
        detailTag("pull-Activity")
        tap("back")
        tap("stay")
        detailTag("forge-linked")
        tap("stay")
        op("forge-start")
        tap("stay")
        assertTrue(fake.params("forge.startText").isEmpty())
        op("write-REVIEW")
        tap("write-submit")
        flush()
        val review = fake.params("forge.review").single()
        assertEquals(JsonPrimitive("request-changes"), review["event"])
        assertEquals(JsonPrimitive("See line"), review["body"])
        val line = review.getValue("comments").jsonArray.single().jsonObject
        assertEquals(JsonPrimitive(20), line["startLine"])
        assertEquals(JsonPrimitive(21), line["line"])
        assertEquals(JsonPrimitive("Please fix"), line["body"])
        assertTrue(fake.params("forge.lineComment").isEmpty())
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun pullMergeShowsExactTermsAndRefusalAndAutomaticMergingIsSeparate() = runTest {
        val fake = browser()
        openMergeablePull(fake)
        op("write-MERGE")
        tag("write-submit").assertIsNotEnabled()
        tap("method-rebase")
        tag("write-title").assertDoesNotExist()
        tag("write-body").assertDoesNotExist()
        tap("method-squash")
        fill("title", "  Title  ")
        fill("body", "Details")
        tap("write-submit")
        flush()
        val question = compose.onNodeWithText("Merge PR #42?", substring = true)
        for (text in
            listOf(
                "Base · main",
                "Method · squash",
                "a".repeat(40),
                "Fix login",
                "Title · Title",
                "Message · Details",
            )) question.assertTextContains(text, substring = true)
        tap("cancel")
        assertTrue(fake.params("forge.merge").isEmpty())
        fake.failNext("forge.merge", "merge_refused", "[reason](https://example.invalid)\u202e")
        tap("write-submit")
        flush()
        tap("confirm")
        flush()
        tag("forge-announcement")
            .assertTextContains(
                revealHidden("[reason](https://example.invalid)\u202e").text,
                substring = true,
            )
        assertTrue(fake.params("forge.setAutoMerge").isEmpty())
        tap("write-dismiss")
        fake.forge.enqueue("pullRequest", fake.forge.mergeablePull { put("mergeable", "behind") })
        op("forge-refresh")
        flush()
        op("write-ENABLE")
        tag("write-submit").assertIsNotEnabled()
        tap("method-merge")
        tap("write-submit")
        flush()
        testScheduler.advanceTimeBy(401)
        op("write-DISABLE")
        flush()
        assertEquals(2, fake.params("forge.setAutoMerge").size)
        op("write-UPDATE")
        flush()
        tag("forge-announcement").assertTextContains("Updating the branch on GitHub.")
        op("write-DRAFT")
        flush()
        testScheduler.advanceTimeBy(401)
        op("write-READY")
        flush()
        op("write-CLOSE")
        compose.onNodeWithText("Close PR #42? It will be closed without merging.").assertExists()
        tap("cancel")
        assertTrue(fake.params("forge.setPullRequestState").isEmpty())
        op("write-CLOSE")
        tap("confirm")
        flush()
        testScheduler.advanceTimeBy(401)
        op("write-REOPEN")
        flush()
        assertEquals(2, fake.params("forge.setPullRequestState").size)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun askForAReviewOnlyAfterChoosingPeopleAndTeams() = runTest {
        val fake = browser(reviewRequests = true)
        pullScreen(fake)
        val choices = fake.forge.example("choices")
        fake.forge.enqueue(
            "choices",
            choices.changed {
                putJsonObject("assignable") {
                    putJsonArray("items") { addJsonObject { put("login", "sky") } }
                    put("more", true)
                }
                putJsonObject("teams") {
                    putJsonArray("items") { addJsonObject { put("slug", "mobile") } }
                    put("more", true)
                }
                put("next", "later")
            },
            choices.changed {
                putJsonObject("teams") {
                    putJsonArray("items") { addJsonObject { put("slug", "web") } }
                    put("more", false)
                }
            },
        )
        tag("forge-detail").performScrollToNode(hasTestTag("write-ASK"))
        tap("write-ASK")
        flush()
        tag("choose-acme/mobile").assertExists()
        fill("reviewer", "sk")
        tag("choose-acme/mobile").assertDoesNotExist()
        tap("choose-sky")
        flush()
        tag("choose-acme/mobile").assertExists()
        fill("reviewer", "web")
        tap("more-reviewers")
        flush()
        assertEquals(JsonPrimitive("later"), fake.params("forge.choices").last()["cursor"])
        tag("choose-acme/mobile").assertDoesNotExist()
        tap("choose-acme/web")
        flush()
        tag("remove-sky").assertContentDescriptionEquals("Remove sky")
        tag("remove-acme/web").assertContentDescriptionEquals("Remove acme/web")
        tag("choose-sky").assertDoesNotExist()
        tap("remove-sky")
        flush()
        tag("remove-sky").assertDoesNotExist()
        tap("choose-sky")
        flush()
        tag("choose-acme/mobile").assertExists()
        assertTrue(fake.params("forge.requestReviews").isEmpty())
        fake.forge.enqueue("requestReviews", fake.forge.example("requestReviews"))
        tap("write-submit")
        flush()
        val sent = fake.params("forge.requestReviews").single()
        assertEquals(JsonPrimitive("sky"), sent.getValue("reviewers").jsonArray.single())
        assertEquals(JsonPrimitive("web"), sent.getValue("teams").jsonArray.single())
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun takeBackPendingRequestsAndAskPastReviewersAgain() = runTest {
        val fake = browser(reviewRequests = true)
        pullScreen(fake)
        val accepted = fake.forge.example("requestReviews")
        fake.forge.enqueue("requestReviews", accepted, accepted)
        for ((name, label) in listOf("brook" to "Take back", "river" to "Ask again")) {
            val button = "reviewer-$name"
            val before = fake.params("forge.requestReviews").size
            awaitText("Keep the cookie.")
            tag("forge-detail").performScrollToNode(hasTestTag(button))
            tag(button).assertTextContains(label)
            tap(button)
            flush()
            val requests = fake.params("forge.requestReviews")
            assertEquals("Requests after the tap on $button", before + 1, requests.size)
            val sent = requests.last()
            assertEquals(JsonPrimitive(42), sent["number"])
            assertEquals(JsonPrimitive(name), sent.getValue("reviewers").jsonArray.single())
            assertTrue(sent.getValue("teams").jsonArray.isEmpty())
            assertEquals(JsonPrimitive(name == "brook"), sent["remove"])
        }
        assertEquals(2, fake.params("forge.requestReviews").size)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun pullConversationFormsAndPermissions() = runTest {
        val fake = browser()
        pullScreen(fake)
        op("write-REVIEW")
        tag("event-approve").assertDoesNotExist()
        tag("event-request-changes").assertDoesNotExist()
        tag("event-comment").assertExists()
        tag("write-body").assertContentDescriptionContains("Review body")
        tap("write-discard")
        op("write-EDIT")
        fill("title", "Renamed")
        tap("write-submit")
        flush()
        assertEquals(
            JsonPrimitive("Renamed"),
            fake.params("forge.editPullRequest").single()["title"],
        )
        op("write-COMMENT")
        fill("body", "A comment")
        tap("write-submit")
        flush()
        assertEquals(1, fake.params("forge.addComment").size)
        detailAction("write-REPLY-thread-2")
        tag("write-body").assertContentDescriptionContains("Reply")
        fill("body", "Reply")
        tap("write-preview")
        tap("write-submit")
        flush()
        assertEquals(JsonPrimitive("thread-2"), fake.params("forge.reply").single()["thread"])
        detailAction("write-RESOLVE-thread-2")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("write-RESOLVE-thread-2").fetchSemanticsNodes().isEmpty()
        }
        detailTag("thread-thread-2")
        testScheduler.advanceTimeBy(401)
        detailAction("write-UNRESOLVE-thread-2")
        flush()
        assertEquals(2, fake.params("forge.resolveThread").size)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun heldEnterAndLockDuringMergeDoNotRepeatOrConfirm() = runTest {
        val fake = browser()
        openMergeablePull(fake)
        op("write-MERGE")
        tap("method-merge")
        tap("write-submit")
        flush()
        val guard =
            org.robolectric.Shadows.shadowOf(
                compose.activity.getSystemService(android.app.KeyguardManager::class.java)
            )
        guard.setIsDeviceLocked(true)
        compose.activity.sendBroadcast(
            android.content.Intent(android.content.Intent.ACTION_SCREEN_OFF)
        )
        compose.waitForIdle()
        tag("write-question").assertDoesNotExist()
        guard.setIsDeviceLocked(false)
        assertTrue(fake.params("forge.merge").isEmpty())
        tap("write-dismiss")
        fake.forge.enqueue("pullRequest", fake.forge.mergeablePull { put("mergeable", "behind") })
        op("forge-refresh")
        flush()
        op("write-UPDATE")
        flush()
        assertEquals(1, fake.params("forge.updateBranch").size)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun regressionDiscardKeepsOtherLineRefusals() = runTest {
        val fake = browser()
        pullScreen(fake)
        detailTag("pull-Files")
        flush()
        detailTag("file-0")
        flush()
        repeat(2) {
            tap("diff-line-0")
            op("write-LINE")
            fill("body", "Line $it")
            tap("pend-line")
        }
        op("write-REVIEW")
        fill("body", "Review")
        fill("pending-0", "bad\u0000")
        tag("write-submit").assertIsNotEnabled()
        tap("discard-line-1")
        tag("write-submit").assertIsNotEnabled()
        fill("pending-0", "Corrected")
        tag("write-submit").assertIsEnabled()
        tap("write-dismiss")
        tap("diff-line-0")
        op("write-LINE")
        fill("body", "Another")
        tap("pend-line")
        op("write-REVIEW")
        fill("pending-1", "bad\u0000")
        tap("discard-line-0")
        tag("write-submit").assertIsNotEnabled()
        fill("pending-0", "Fixed")
        tag("write-submit").assertIsEnabled()
    }

    @Test
    @Config(qualifiers = "w480dp-h700dp")
    fun regressionReplyDismissalRestoresThreadFocus() = runTest {
        val fake = browser()
        pullScreen(fake)
        val reply = "write-REPLY-thread-2"
        detailTag(reply)
        tap("write-dismiss")
        compose.waitForIdle()
        tag(reply).assertIsFocused()
        compose.onAllNodes(hasTestTag("forge-title") and isFocused()).assertCountEquals(0)
        assertTrue(fake.params("forge.reply").isEmpty())
    }

    private fun TestScope.openReviewPatch() {
        detailTag("pull-Files")
        flush()
        detailTag("file-0")
        flush()
        awaitTag("diff-line-0")
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun rangeActionsRequireALaterLineOnTheChosenSide() = runTest {
        val fake = browser()
        pullScreen(fake)
        val page = fake.forge.example("fileDiff")
        fake.forge.enqueue(
            "fileDiff",
            page.changed {
                put(
                    "diff",
                    page.getValue("diff").jsonObject.changed {
                        put(
                            "hunks",
                            Json.parseToJsonElement(
                                """[{"oldStart":2,"newStart":8,"lines":[{"kind":"removed","text":"old"},{"kind":"context","text":"context"},{"kind":"added","text":"new"}]}]"""
                            ),
                        )
                    },
                )
            },
        )
        openReviewPatch()
        fun actions(index: Int) =
            tag("diff-line-$index")
                .fetchSemanticsNode()
                .config[androidx.compose.ui.semantics.SemanticsActions.CustomActions]
                .map { it.label }
        assertEquals(listOf("Select old line 2"), actions(0))
        assertEquals(listOf("Select new line 9"), actions(2))
        tag("diff-line-0").performTouchInput { longClick() }
        assertEquals(listOf("Select old line 2"), actions(0))
        assertEquals(
            listOf("Select old line 3", "End range at old line 3", "Select new line 8"),
            actions(1),
        )
        assertEquals(listOf("Select new line 9"), actions(2))
        tap("diff-line-1")
        tag("forge-announcement").assertTextContains("lib/a · old · lines 2–3")
        tap("diff-line-0")
        tag("forge-announcement").assertTextContains("lib/a · old · line 2")
        tag("diff-line-2").performTouchInput { longClick() }
        tag("forge-announcement").assertTextContains("lib/a · new · line 9")
        assertTrue(actions(1).none { it.startsWith("End range") })
        val gate = fake.hold("forge.account")
        op("forge-refresh")
        flush()
        tag("diff-line-0").assertIsNotEnabled()
        tag("write-LINE").assertDoesNotExist()
        gate.complete(Unit)
        flush()
        tag("diff-line-0").assertIsEnabled()
        fake.drop()
        flush()
        tag("diff-line-0").assertIsNotEnabled()
        tag("write-LINE").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun pullToRefreshReadsTheSignedInNameAgain() = runTest {
        val fake = browser()
        loaded("forge-row-42")
        tag("forge-row-42").assert(!hasContentDescription("Yours", substring = true))
        val account = fake.forge.example("account").changed { put("login", "river") }
        repeat(3) { fake.forge.enqueue("account", account) }
        op("forge-refresh")
        flush()
        loaded("forge-row-42")
        assertEquals(JsonPrimitive(true), fake.params("forge.account").last()["refresh"])
        tag("forge-row-42").assertContentDescriptionContains("Yours", substring = true)
    }

    @Test
    @Config(qualifiers = "w900dp-h1000dp")
    fun anotherRowAsksBeforeDroppingAPendingReview() = runTest {
        val fake = browser()
        val page = fake.forge.example("pullRequests")
        val first = page.getValue("items").jsonArray.first().jsonObject
        val other = first.changed { put("number", 43) }
        repeat(4) {
            fake.forge.enqueue(
                "pullRequests",
                page.changed { put("items", JsonArray(listOf(first, other))) },
            )
        }
        op("forge-refresh")
        flush()
        loaded("forge-row-43")
        pullScreen(fake)
        openReviewPatch()
        tap("diff-line-0")
        op("write-LINE")
        fill("body", "Pending")
        tap("pend-line")
        flush()
        tap("back")
        flush()
        loaded("forge-row-43")
        tap("forge-row-43")
        flush()
        tap("stay")
        flush()
        assertEquals(
            "42",
            shell.machines.value!!.single().sessions!!.forge.store!!.state.value.item,
        )
        tap("forge-row-43")
        flush()
        tap("discard-leave")
        flush()
        assertEquals(
            "43",
            shell.machines.value!!.single().sessions!!.forge.store!!.state.value.item,
        )
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun reviewHeadAndEachPendingLineNeedExplicitReplacement() = runTest {
        val fake = browser()
        pullScreen(fake)
        openReviewPatch()
        tap("diff-line-0")
        op("write-LINE")
        tag("pend-line").assertIsNotEnabled()
        fill("body", "Pending")
        tag("pend-line").assertTextContains("Start a review")
        tap("pend-line")
        tap("diff-line-0")
        op("write-LINE")
        tag("pend-line").assertTextContains("Add to review")
        fill("body", "Single")
        tap("write-dismiss")
        op("write-REVIEW")
        fill("body", "Review")
        val page = fake.forge.example("pullRequest")
        val next = "c".repeat(64)
        fake.forge.enqueue(
            "pullRequest",
            page.changed {
                put(
                    "pullRequest",
                    page.getValue("pullRequest").jsonObject.changed { put("headCommit", next) },
                )
            },
        )
        op("forge-refresh")
        flush()
        tag("use-head").assertIsNotEnabled()
        tag("write-submit").assertIsNotEnabled()
        tap("write-dismiss")
        detailTag("file-0")
        flush()
        tap("diff-line-0")
        op("write-LINE")
        tag("write-body").assertTextContains("Single")
        tag("write-submit").assertIsNotEnabled()
        tag("use-head").assertDoesNotExist()
        tap("use-line")
        tag("write-submit").assertIsEnabled()
        tap("write-dismiss")
        op("write-REVIEW")
        tag("anchor-0").assertDoesNotExist()
        tap("use-head")
        tag("write-submit").assertIsNotEnabled()
        tap("anchor-0")
        tag("write-submit").assertIsEnabled()
        val gate = fake.hold("forge.review")
        tap("write-submit")
        flush()
        tag("discard-line-0").assertIsNotEnabled()
        tag("anchor-0").assertIsNotEnabled()
        tag("write-pending-0").assert(hasSetTextAction().not())
        fill("body", "New text")
        repeat(3) { tap("back") }
        tag("discard-leave").assertIsNotEnabled()
        tap("stay")
        gate.complete(Unit)
        flush()
        val draft =
            shell.machines.value!!.single().sessions!!.drafts.forge.drafts.value.values.single {
                it.action == ForgeOperation.REVIEW
            }
        assertEquals("New text", draft.body)
        assertTrue(draft.lines.isEmpty())
        val sent = fake.params("forge.review").single()
        assertEquals(JsonPrimitive(next), sent["commit"])
        assertEquals(
            JsonPrimitive("Pending"),
            sent.getValue("comments").jsonArray.single().jsonObject["body"],
        )
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun mergeQuestionOmitsUnsentFieldsAndUnrelatedHeadlines() = runTest {
        val fake = browser()
        openMergeablePull(fake)
        op("write-MERGE")
        tap("method-merge")
        fill("title", "  Custom  ")
        fill("body", "Message")
        val next = "b".repeat(40)
        fake.forge.enqueue("pullRequest", fake.forge.mergeablePull(next))
        op("forge-refresh")
        flush()
        tag("method-squash").assertIsNotEnabled()
        tag("write-submit").assertIsNotEnabled()
        tap("use-head")
        tag("write-submit").assertIsNotEnabled()
        tap("method-rebase")
        tap("write-submit")
        flush()
        compose
            .onNodeWithText("Merge PR #42?", substring = true)
            .assertTextEquals("Merge PR #42?\nBase · main\nMethod · rebase\nHead · $next\n")
        tap("cancel")
        tap("method-merge")
        fill("title", "")
        fill("body", "")
        tap("write-submit")
        flush()
        compose
            .onNodeWithText("Merge PR #42?", substring = true)
            .assertTextEquals("Merge PR #42?\nBase · main\nMethod · merge\nHead · $next\n")
        tap("confirm")
        flush()
        val sent = fake.params("forge.merge").single()
        assertFalse("title" in sent || "message" in sent)
        assertEquals(JsonPrimitive(next), sent["expectedHead"])
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun threadPermissionsBusyStateAndUncertainDraftAreEnforced() = runTest {
        val fake = browser()
        pullScreen(fake)
        val reply = "write-REPLY-thread-2"
        val resolve = "write-RESOLVE-thread-2"
        val gate = fake.hold("forge.resolveThread")
        fake.failNext("forge.resolveThread", "forge_forbidden", "Denied")
        detailTag(resolve)
        flush()
        compose.waitUntil(10000) {
            compose
                .onAllNodes(hasTestTag(reply) and isNotEnabled())
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag(resolve).assertIsNotEnabled()
        gate.complete(Unit)
        flush()
        compose.waitUntil(10000) {
            compose.onAllNodes(hasTestTag(reply) and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        detailTag(reply)
        fill("body", "Original")
        fake.failNext("forge.reply", "forge_failed", "The change may have happened.")
        tap("write-submit")
        flush()
        tag("write-body").assert(hasSetTextAction().not())
        tap("write-refresh")
        flush()
        tag("write-submit").assertIsNotEnabled()
        tag("write-body").assertTextContains("Original")
        tap("write-dismiss")
        val page = fake.forge.example("pullRequest")
        val pull = page.getValue("pullRequest").jsonObject
        fake.forge.enqueue(
            "pullRequest",
            page.changed {
                put(
                    "pullRequest",
                    pull.changed {
                        putJsonArray("threads") {
                            add(
                                pull.getValue("threads").jsonArray.single().jsonObject.changed {
                                    put("canReply", false)
                                    put("canResolve", false)
                                }
                            )
                        }
                    },
                )
            },
        )
        op("forge-refresh")
        flush()
        tag("forge-detail").performScrollToNode(hasTestTag("thread-thread-2"))
        tag(reply).assertDoesNotExist()
        tag(resolve).assertDoesNotExist()
        assertEquals(1, fake.params("forge.reply").size)
    }

    /** A forge whose pull requests are open until they are closed here, except for [refused]. */
    private class Pulls(val fake: FakeMachine, val name: String = "weather") {
        val titles =
            mapOf(
                100 to "Move the units to the settings",
                103 to "Remove the old wind chart",
                105 to "Warn before a storm",
                106 to "Sort the towns by name",
                108 to "Load the radar pictures one by one",
                109 to "Add a dark map",
            )
        val states = titles.mapValues { "open" }.toMutableMap().apply { put(108, "merged") }
        val refused = mutableSetOf<Int>()
        val sent
            get() =
                fake.params("forge.setPullRequestState").map {
                    it.getValue("number").jsonPrimitive.int
                }

        private fun row(number: Int, sample: JsonObject) = sample.changed {
            put("number", number)
            put("title", titles.getValue(number))
            put("state", states.getValue(number))
            put("updatedAt", System.currentTimeMillis() - number * 60_000L)
            put("sessions", JsonArray(emptyList()))
        }

        init {
            val page = fake.forge.example("pullRequests")
            val sample = page.getValue("items").jsonArray.first().jsonObject
            val place = page.getValue("repository").jsonObject.changed { put("name", name) }
            fake.answers("forge.pullRequests") { params ->
                val filter = params["filter"]?.jsonObject
                val asked = filter?.get("review") == JsonPrimitive("requested-from-me")
                val rows =
                    states.keys.filter { !asked && states[it] != "closed" }.map { row(it, sample) }
                page.changed {
                    put("repository", place)
                    put("items", JsonArray(rows))
                    put("total", rows.size)
                    put("next", JsonNull)
                }
            }
            fake.answers("forge.pullRequest") { params ->
                val item = fake.forge.example("pullRequest")
                val pull =
                    item.getValue("pullRequest").jsonObject.changed {
                        put("number", params.getValue("number"))
                        put("state", states.getValue(params.getValue("number").jsonPrimitive.int))
                    }
                item.changed {
                    put("repository", place)
                    put("pullRequest", pull)
                }
            }
            fake.sends("forge.setPullRequestState") { params ->
                val number = params.getValue("number").jsonPrimitive.int
                if (number in refused)
                    ReplyError(
                        "forge_no_permission",
                        "This GitHub sign-in may not close this pull request.",
                    )
                else null
            }
            fake.answers("forge.setPullRequestState") { params ->
                val number = params.getValue("number").jsonPrimitive.int
                states[number] = "closed"
                buildJsonObject { put("pullRequest", row(number, sample)) }
            }
        }
    }

    private suspend fun TestScope.pulls(
        vararg off: String = emptyArray(),
        names: List<String> = listOf("weather"),
        prepare: Pulls.() -> Unit = {},
    ): Map<String, Pulls> {
        val found = mutableMapOf<String, Pulls>()
        val fakes =
            computers(*names.map { it to listOf(FakeMachine.project("p-$it", it)) }.toTypedArray())
        for ((name, fake) in fakes) found[name] = Pulls(fake, name).apply(prepare)
        openForgeList()
        flush()
        for (name in off) fakes.getValue(name).drop()
        flush()
        return found
    }

    private fun TestScope.hold(row: String) {
        tag("forge-row-$row").performTouchInput { longClick() }
        flush()
    }

    private fun TestScope.press(row: Int) {
        tag("forge-row-$row").performClick()
        flush()
    }

    private fun box(number: Int) =
        compose.onNodeWithTag("forge-box-$number", useUnmergedTree = true)

    private fun TestScope.goBack() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        flush()
    }

    private fun says(text: String) = compose.onNodeWithText(text, substring = true).assertExists()

    @Test
    @Config(qualifiers = "w412dp-h915dp")
    fun holdingARowTicksItAndPressesTickTheOthers() = runTest {
        val pulls = pulls().getValue("weather")
        tag("forge-row-100").assert(hasMoreNamed("Select"))
        tag("forge-row-108").assert(!hasMoreNamed("Select"))
        hold("108")
        tag("forge-select-end").assertDoesNotExist()
        goBackFromItem()
        hold("100")
        says("1 selected")
        box(100).assertExists()
        box(103).assertExists()
        box(108).assertDoesNotExist()
        tag("forge-row-108").assertIsNotEnabled()
        for (gone in listOf("forge-search-open", "forge-filters", "forge-ISSUES")) tag(gone)
            .assertDoesNotExist()
        press(103)
        says("2 selected")
        tag("forge-row-103")
            .assertIsSelected()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Selected"))
            .assertHeightIsAtLeast(64.dp)
        tag("forge-row-105").assertIsNotSelected()
        press(103)
        says("1 selected")
        press(100)
        tag("forge-select-end").assertDoesNotExist()
        tag("forge-filters").assertExists()

        val more = tag("forge-row-100").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        compose.runOnUiThread { more.single { it.label == "Select" }.action() }
        flush()
        says("1 selected")
        press(105)
        RuntimeEnvironment.setQualifiers("w915dp-h412dp")
        compose.activityRule.scenario.recreate()
        awaitTag("forge-select-end")
        flush()
        says("2 selected")
        goBack()
        tag("forge-select-end").assertDoesNotExist()
        tag("forge-ISSUES").assertExists()
        hold("100")
        tap("forge-select-end")
        flush()
        tag("forge-ISSUES").assertExists()
        assertTrue(pulls.sent.isEmpty())
    }

    /** A hold on a row that cannot be ticked opens it, as a press does. */
    private fun TestScope.goBackFromItem() {
        loaded("forge-title")
        goBack()
        tag("forge-rows").assertExists()
    }

    private fun hasMoreNamed(name: String) =
        SemanticsMatcher("has the action $name") { node ->
            node.config.getOrNull(SemanticsActions.CustomActions).orEmpty().any { it.label == name }
        }

    @Test
    @Config(qualifiers = "w412dp-h915dp")
    fun theQuestionNamesAllAndCancelSendsNothing() = runTest {
        val pulls = pulls(names = listOf("weather", "garden")).getValue("weather")
        val rows = compose.onAllNodesWithTag("forge-row-100")
        rows.assertCountEquals(2)
        rows[0].performTouchInput { longClick() }
        flush()
        rows[1].performClick()
        flush()
        tap("forge-select-close")
        flush()
        says("Close 2 PRs?")
        says("They are closed without merging, as @octocat.")
        compose.onAllNodesWithText("#100 Move the units to the settings").assertCountEquals(2)
        says("acme/garden · @octocat")
        says("acme/weather · @octocat")
        tap("cancel")
        flush()
        says("2 selected")
        tap("forge-select-close")
        flush()
        compose.runOnUiThread {
            (ShadowDialog.getLatestDialog() as ComponentDialog)
                .onBackPressedDispatcher
                .onBackPressed()
        }
        flush()
        tag("confirm").assertDoesNotExist()
        says("2 selected")
        tap("forge-select-close")
        flush()
        assertTrue(pulls.sent.isEmpty())
        pulls.fake.drop()
        flush()
        says("Close 1 PR?")
        says("#100 Move the units to the settings")
        tap("cancel")
        flush()
        says("1 selected")
    }

    @Test
    @Config(qualifiers = "w412dp-h915dp")
    fun oneRefusalLeavesTheOthersClosedAndIsTriedAgainAlone() = runTest {
        val pulls = pulls { refused += 103 }.getValue("weather")
        hold("100")
        press(103)
        press(105)
        val held = pulls.fake.hold("forge.setPullRequestState")
        tap("forge-select-close")
        flush()
        tap("confirm")
        flush()
        tag("forge-select-end").assertDoesNotExist()
        says("Closing 1 of 3…")
        hold("106")
        tag("forge-select-close")
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Wait until the others are closed.",
                )
            )
        goBack()
        tap("forge-ISSUES")
        flush()
        tag("forge-closing").assertDoesNotExist()
        held.complete(Unit)
        flush()
        flush()
        tap("forge-PULLS")
        flush()
        assertEquals(listOf(100, 103, 105), pulls.sent)
        tag("forge-closed-notice").assertExists()
        says("2 PRs closed, 1 not closed")
        says("#103 Remove the old wind chart")
        says("acme/weather · This GitHub sign-in may not close this PR.")
        tag("forge-row-100").assertDoesNotExist()
        tag("forge-row-103").assertExists()
        compose.mainClock.advanceTimeBy(20_000)
        flush()
        pulls.refused.clear()
        tap("forge-closed-again")
        flush()
        says("Close 1 PR?")
        tap("confirm")
        flush()
        flush()
        assertEquals(listOf(100, 103, 105, 103), pulls.sent)
        says("1 PR closed")
        compose.mainClock.advanceTimeBy(15_500)
        flush()
        tag("forge-closed-notice").assertDoesNotExist()
        tag("forge-row-103").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w412dp-h915dp")
    fun aRowOfAComputerThatIsNotConnectedCannotBeTicked() = runTest {
        val all = pulls("garden", names = listOf("garden", "weather"))
        val rows = compose.onAllNodesWithTag("forge-row-100")
        rows[0].assertIsNotEnabled()
        rows[0].performTouchInput { longClick() }
        flush()
        tag("forge-select-end").assertDoesNotExist()
        rows[1].performTouchInput { longClick() }
        flush()
        says("1 selected")
        all.getValue("weather").fake.drop()
        flush()
        tag("forge-select-end").assertDoesNotExist()
        all.getValue("weather").fake.connect()
        flush()
        tag("forge-select-end").assertDoesNotExist()
    }

    @Test
    @Config(
        qualifiers = "w412dp-h915dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun closingSeveralLight() = runTest { closingPictures("light") }

    @Test
    @Config(
        qualifiers = "w320dp-h640dp-notnight-xhdpi",
        fontScale = 2f,
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun closingSeveralWithTheLargestText() = runTest { closingPictures("large") }

    private suspend fun TestScope.closingPictures(theme: String) {
        val pulls = pulls { refused += 103 }.getValue("weather")
        fun picture(name: String, question: Boolean = false) {
            val file = File("../../../proof/closing-$name-$theme.png")
            checkNotNull(file.parentFile).mkdirs()
            val shown = if (question) compose.onNode(isDialog()) else compose.onRoot()
            file.outputStream().use {
                assertTrue(
                    shown
                        .captureToImage()
                        .asAndroidBitmap()
                        .compress(Bitmap.CompressFormat.PNG, 100, it)
                )
            }
        }
        fun row(number: Int) {
            tag("forge-rows").performScrollToNode(hasTestTag("forge-row-$number"))
        }
        hold("100")
        for (number in listOf(103, 105)) {
            row(number)
            press(number)
        }
        row(100)
        flush()
        says("3 selected")
        tag("forge-select-close").assertIsDisplayed()
        tag("forge-select-end").assertIsDisplayed()
        picture("selected")
        tap("forge-select-close")
        flush()
        tag("confirm").assertIsDisplayed()
        tag("cancel").assertIsDisplayed()
        picture("question", question = true)
        tap("confirm")
        flush()
        flush()
        assertEquals(listOf(100, 103, 105), pulls.sent)
        tag("forge-closed-notice").assertExists()
        tag("forge-row-103").assertIsDisplayed()
        picture("ended")
    }
}
