package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ForgeCheck
import io.github.wilsonwan.whaleshark.protocol.ForgeChecks
import io.github.wilsonwan.whaleshark.protocol.ForgeComment
import io.github.wilsonwan.whaleshark.protocol.ForgeComments
import io.github.wilsonwan.whaleshark.protocol.ForgeCommit
import io.github.wilsonwan.whaleshark.protocol.ForgeCounts
import io.github.wilsonwan.whaleshark.protocol.ForgeIssue
import io.github.wilsonwan.whaleshark.protocol.ForgePerson
import io.github.wilsonwan.whaleshark.protocol.ForgePull
import io.github.wilsonwan.whaleshark.protocol.ForgeRelated
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.ForgeReview
import io.github.wilsonwan.whaleshark.protocol.ForgeRow
import io.github.wilsonwan.whaleshark.protocol.ForgeRun
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.ForgeThread
import io.github.wilsonwan.whaleshark.protocol.PullDetail
import io.github.wilsonwan.whaleshark.protocol.PullViewer
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import java.time.ZoneOffset
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ForgeOverviewTest {
    private suspend fun TestScope.reviewList(
        test: suspend (FakeMachine, ForgeOverview, ForgeSource, JsonObject) -> Unit
    ) {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.connect()
        val sessions =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        val source = ForgeSource("m", "office", sessions, "p", "Widget")
        val overview = ForgeOverview(backgroundScope, null)
        val page =
            fake.forge.example("pullRequests").changed {
                putJsonArray("items") {
                    add(
                        fake.forge.mergeablePull { put("review", JsonNull) }.getValue("pullRequest")
                    )
                }
                put("next", JsonNull)
            }
        test(fake, overview, source, page)
    }

    @Test
    fun disconnectDuringReviewLookupInvalidatesReadiness() = runTest {
        reviewList { fake, overview, source, page ->
            val empty = page.changed { putJsonArray("items") {} }
            fake.forge.enqueue("pullRequests", page, page, page)
            fake.forge.enqueue("requested-from-me", empty, empty, page)
            fun load(fresh: Boolean) {
                overview.load(listOf(source), fresh)
                testScheduler.runCurrent()
            }
            fun entry() = overview.entries(listOf(source)).single()
            load(false)
            assertTrue(!entry().withholdReady)
            fake.hold("forge.pullRequests").complete(Unit)
            val review = fake.hold("forge.pullRequests")
            load(true)
            assertEquals(4, fake.params("forge.pullRequests").size)
            fake.drop()
            testScheduler.runCurrent()
            assertTrue(entry().reviewsIncomplete)
            fake.connect()
            load(false)
            assertEquals(ForgeOverview.ASKED, entry().group)
            review.complete(Unit)
        }
    }

    @Test
    fun aFailedReviewLookupKeepsKnownRequestsUntilRetry() = runTest {
        reviewList { fake, overview, source, page ->
            fake.forge.enqueue("pullRequests", page, page, page, page)
            fake.forge.enqueue(
                "requested-from-me",
                buildJsonObject {},
                page,
                buildJsonObject {},
                page.changed { putJsonArray("items") {} },
            )
            fun load(fresh: Boolean): ForgeEntry {
                overview.load(listOf(source), fresh)
                testScheduler.runCurrent()
                return overview.entries(listOf(source)).single()
            }
            val unknown = load(false)
            assertTrue(unknown.reviewsIncomplete)
            assertEquals("Open", (unknown.row as ForgePull).forgeState(unknown.withholdReady).words)
            assertEquals(ForgeOverview.ASKED, load(false).group)
            overview.setFilter(overview.filter().copy(sort = "created"))
            val retained = load(true)
            assertTrue(retained.reviewsIncomplete)
            assertEquals(ForgeOverview.ASKED, retained.group)
            val retry = load(false)
            assertEquals("Other", retry.group)
            assertEquals(
                "Ready to merge",
                (retry.row as ForgePull).forgeState(retry.withholdReady).words,
            )
        }
    }

    @Test
    fun switchingBackToACachedSortCannotRestoreReadiness() = runTest {
        reviewList { fake, overview, source, page ->
            val empty = page.changed { putJsonArray("items") {} }
            fake.forge.enqueue("pullRequests", page, page, page, page, page)
            fake.forge.enqueue("requested-from-me", empty, buildJsonObject {}, empty, page, page)
            fun sorted(sort: String): ForgeEntry {
                overview.setFilter(overview.filter().copy(sort = sort))
                overview.load(listOf(source))
                testScheduler.runCurrent()
                return overview.entries(listOf(source)).single()
            }
            assertTrue(!sorted("created").withholdReady)
            assertTrue(sorted("comments").reviewsIncomplete)
            assertTrue(!sorted("created").withholdReady)
            assertEquals(6, fake.params("forge.pullRequests").size)
            assertEquals(ForgeOverview.ASKED, sorted("comments").group)
            assertEquals(ForgeOverview.ASKED, sorted("created").group)
        }
    }

    @Test
    fun failedAccountReadCannotReuseAnotherAccountsRequests() = runTest {
        reviewList { fake, overview, source, page ->
            fake.forge.enqueue("pullRequests", page, page)
            fake.forge.enqueue("requested-from-me", page, buildJsonObject {})
            overview.load(listOf(source))
            testScheduler.runCurrent()
            assertEquals(ForgeOverview.ASKED, overview.entries(listOf(source)).single().group)
            fake.failNext("forge.account", "internal", "Unavailable")
            overview.load(listOf(source), fresh = true)
            testScheduler.runCurrent()
            val entry = overview.entries(listOf(source)).single()
            assertTrue(entry.reviewsIncomplete)
            assertEquals("Other", entry.group)
        }
    }

    @Test
    fun reconnectRefreshesUnreadableReviewPages() = runTest {
        reviewList { fake, overview, source, page ->
            fake.forge.enqueue("pullRequests", page, page)
            fake.forge.enqueue("requested-from-me", page.changed { put("unreadable", 1) }, page)
            overview.load(listOf(source))
            testScheduler.runCurrent()
            assertTrue(overview.entries(listOf(source)).single().reviewsIncomplete)
            fake.drop()
            fake.connect()
            overview.load(listOf(source))
            testScheduler.runCurrent()
            assertEquals(JsonPrimitive(true), fake.params("forge.pullRequests").last()["refresh"])
            assertTrue(!overview.entries(listOf(source)).single().reviewsIncomplete)
        }
    }

    @Test
    fun loadingMoreRestartsReviewsWhenTheAccountIsUnconfirmed() = runTest {
        reviewList { fake, overview, source, page ->
            fake.forge.enqueue("pullRequests", page.changed { put("next", "more") }, page)
            fake.forge.enqueue("requested-from-me", page, page)
            overview.load(listOf(source))
            testScheduler.runCurrent()
            fake.failNext("forge.account", "internal", "Unavailable")
            overview.more(source)
            testScheduler.runCurrent()
            assertEquals(ForgeOverview.ASKED, overview.entries(listOf(source)).single().group)
            assertEquals(4, fake.params("forge.pullRequests").size)
        }
    }

    @Test
    fun aFailedListAfterAnAccountChangeClearsRequestsAcrossSorts() = runTest {
        reviewList { fake, overview, source, page ->
            fake.forge.enqueue("pullRequests", page, page)
            fake.forge.enqueue("requested-from-me", page, page)
            val original = overview.filter()
            overview.load(listOf(source))
            testScheduler.runCurrent()
            overview.setFilter(original.copy(sort = "created"))
            overview.load(listOf(source))
            testScheduler.runCurrent()
            fake.forge.enqueue(
                "account",
                fake.forge.example("account").changed { put("login", "bea") },
            )
            fake.failNext("forge.pullRequests", "internal", "Unavailable")
            overview.load(listOf(source), fresh = true)
            testScheduler.runCurrent()
            fun incomplete() {
                val entry = overview.entries(listOf(source)).single()
                assertEquals("Other", entry.group)
                assertTrue(entry.reviewsIncomplete)
            }
            incomplete()
            overview.setFilter(original)
            incomplete()
        }
    }

    @Test
    fun anOlderSortCannotEraseANewRequest() = runTest {
        reviewList { fake, overview, source, page ->
            fake.forge.enqueue("pullRequests", page, page)
            fake.forge.enqueue("requested-from-me", page.changed { putJsonArray("items") {} }, page)
            fake.hold("forge.pullRequests").complete(Unit)
            val pending = fake.hold("forge.pullRequests")
            overview.load(listOf(source), fresh = true)
            testScheduler.runCurrent()
            overview.setFilter(overview.filter().copy(sort = "comments"))
            overview.load(listOf(source))
            testScheduler.runCurrent()
            assertEquals(ForgeOverview.ASKED, overview.entries(listOf(source)).single().group)
            pending.complete(Unit)
            testScheduler.runCurrent()
            val entry = overview.entries(listOf(source)).single()
            assertEquals(ForgeOverview.ASKED, entry.group)
            assertTrue(!entry.reviewsIncomplete)
        }
    }

    @Test
    fun heldRowsAnnounceTheApproval() {
        val time = TimeWords(ZoneOffset.UTC, hours24 = false)
        val checks = ForgeChecks("failed", ForgeCounts(0, 1, 0, 0), held = 1)
        assertTrue(pull(1).copy(checks = checks).description(time).contains("Waits for your yes"))
        assertTrue(
            run("completed", "needs-action").description(time).contains("Waits for your yes")
        )
    }

    private fun pull(
        number: Int,
        author: String = "someone",
        state: String = "open",
        checks: String = "passed",
        review: String? = null,
        mergeable: String = "blocked",
    ) =
        ForgePull(
            number = number,
            title = "Pull $number",
            state = state,
            url = null,
            author = ForgePerson(author),
            labels = emptyList(),
            labelsMore = false,
            assignees = emptyList(),
            assigneesMore = false,
            milestone = null,
            comments = 0,
            createdAt = 0,
            updatedAt = number.toLong(),
            head = "topic",
            base = "main",
            headCommit = "a".repeat(40),
            checks = ForgeChecks(checks, ForgeCounts(0, 0, 0, 0)),
            review = review,
            mergeable = mergeable,
            autoMerge = false,
            additions = 1,
            deletions = 1,
            changedFiles = 1,
            sessions = emptyList(),
        )

    @Test
    fun rowsMarkHiddenCharactersAsThePageDoes() {
        val mark = "\u202E"
        val row = pull(42, author = "someone$mark").copy(title = "pull$mark\nnext")
        assertEquals("pullhidden character U+202E next", row.rowTitle().text)
        assertEquals("#42 · someonehidden character U+202E", row.rowFacts().text)
    }

    private fun issue(number: Int, author: String, assignees: List<String> = emptyList()) =
        ForgeIssue(
            number = number,
            title = "Issue $number",
            state = "open",
            url = null,
            author = ForgePerson(author),
            labels = emptyList(),
            labelsMore = false,
            assignees = assignees.map(::ForgePerson),
            assigneesMore = false,
            milestone = null,
            comments = 0,
            createdAt = 0,
            updatedAt = 0,
            stateReason = null,
            subIssues = null,
        )

    @Test
    fun theMarkOfAnIssueSaysWhetherItIsOpenAndHowItWasClosed() {
        fun mark(state: String, reason: String? = null) =
            issue(1, "someone").copy(state = state, stateReason = reason).kind().let {
                it.words to it.color
            }
        assertEquals("Open" to ColorTokens.githubOpen, mark("open"))
        assertEquals("Open" to ColorTokens.githubOpen, mark("open", "reopened"))
        assertEquals("Closed" to ColorTokens.githubMerged, mark("closed", "completed"))
        assertEquals("Closed" to ColorTokens.githubMerged, mark("closed"))
        assertEquals(
            "Closed as not planned" to ColorTokens.githubMerged,
            mark("closed", "not-planned"),
        )
    }

    private fun run(status: String, result: String?) =
        ForgeRun(
            id = "1",
            number = 1,
            attempt = 1,
            title = "Run",
            workflow = "Checks",
            event = "push",
            branch = "main",
            headCommit = "a".repeat(40),
            actor = null,
            pullRequests = emptyList(),
            pullRequestsMore = false,
            url = null,
            status = status,
            result = result,
            startedAt = null,
            createdAt = 0,
            updatedAt = 0,
        )

    private fun read(requested: Set<String> = emptySet()) =
        ForgeRead(null, emptyList(), requested, "me", 0, null)

    @Test
    fun groupsPullRequestsIssuesAndRuns() {
        val asked = read(setOf("1"))
        assertEquals("Needs your review", ForgeOverview.group(pull(1), asked))
        assertEquals("Yours", ForgeOverview.group(pull(1, author = "me"), asked))
        assertEquals("Other", ForgeOverview.group(pull(2, state = "draft"), asked))
        assertEquals("Other", ForgeOverview.group(pull(3, state = "merged"), asked))
        assertEquals("Assigned to you", ForgeOverview.group(issue(4, "me", listOf("me")), read()))
        assertEquals("Yours", ForgeOverview.group(issue(5, "me"), read()))
        assertEquals("Other", ForgeOverview.group(issue(6, "you"), read()))
        assertEquals(
            "Waits for your yes",
            ForgeOverview.group(run("completed", "needs-action"), read()),
        )
        assertEquals("Running", ForgeOverview.group(run("queued", null), read()))
        assertEquals("Failed", ForgeOverview.group(run("completed", "timed-out"), read()))
        assertEquals("Earlier", ForgeOverview.group(run("completed", "passed"), read()))
        assertEquals(
            listOf("Waits for your yes", "Running", "Failed", "Earlier"),
            ForgeOverview.groups(ForgeTab.RUNS),
        )
    }

    @Test
    fun aRowShowsTheStateThatMattersMost() {
        assertEquals(
            "Conflicts",
            pull(1, checks = "failed", mergeable = "conflicting").forgeState().words,
        )
        assertEquals(
            "Checks failed",
            pull(1, checks = "failed", review = "required").forgeState().words,
        )
        assertEquals("Changes asked", pull(1, review = "changes-requested").forgeState().words)
        assertEquals(
            "Review needed",
            pull(1, checks = "pending", review = "required").forgeState().words,
        )
        assertEquals("Checks running", pull(1, checks = "pending").forgeState().words)
        assertEquals("Ready to merge", pull(1, mergeable = "clean").forgeState().words)
        assertEquals("Approved", pull(1, review = "approved").forgeState().words)
        assertEquals("Draft", pull(1, state = "draft").forgeState().words)
    }

    @Test
    fun aPullRequestIsGreenOnlyWhenReadyThenPurpleOrRed() {
        fun color(pull: ForgePull, asked: Boolean = false) = pull.pullState(asked).color
        val ready = pull(1, mergeable = "clean")
        assertEquals(null, color(ready.copy(review = "required")))
        assertEquals(ColorTokens.githubOpen, color(ready))
        assertEquals(ColorTokens.githubOpen, color(pull(1, mergeable = "unstable")))
        assertEquals(null, color(ready, asked = true))
        assertEquals("Open", ready.forgeState(asked = true).words)
        assertEquals(null, color(pull(1)))
        assertEquals(null, color(pull(1, state = "draft", mergeable = "clean")))
        for (checks in listOf("failed", "pending")) assertEquals(
            null,
            color(pull(1, checks = checks, mergeable = "clean")),
        )
        assertEquals(
            null,
            color(pull(1, review = "changes-requested", mergeable = "clean")),
        )
        assertEquals(ColorTokens.githubMerged, color(pull(1, state = "merged")))
        assertEquals(ColorTokens.githubClosed, color(pull(1, state = "closed")))
    }

    private fun detail(
        summary: ForgePull,
        checks: List<String> = emptyList(),
        reviews: List<String> = emptyList(),
        requested: List<String> = emptyList(),
    ) =
        PullDetail(
            summary = summary,
            body = "",
            cut = false,
            commentPage = ForgeComments(emptyList(), null),
            locked = false,
            checks =
                checks.mapIndexed { i, state -> ForgeCheck("check $i", state, null, null, null) },
            truncated = false,
            commits = emptyList(),
            commitsTotal = 0,
            reviews = reviews.map { ForgeReview(ForgePerson(it), "approved", 0) },
            requestedReviewers = requested.map(::ForgePerson),
            threads = emptyList(),
            threadsMore = false,
            mergeMethods = listOf("squash"),
            viewer = PullViewer(canEdit = true, canMerge = true, canReview = true),
        )

    @Test
    fun anOpenBaseKeepsAnApprovedPullFromLookingReady() {
        val chain = listOf(ForgeRelated(1, "Grid", "open"), ForgeRelated(2, "Layout", "open"))
        val current = detail(pull(2, mergeable = "clean")).copy(chain = chain)
        assertEquals("Can be merged", mergeLine(current).title)
        assertEquals("Base PR #1 is unmerged", mergeLine(current).detail)
    }

    @Test
    fun theStatusCardSaysWhereAPullRequestStands() {
        val failing = detail(pull(1, checks = "failed"), listOf("passed", "failed", "passed"))
        assertEquals("1 of 3 checks failed", checksLine(failing).title)
        assertEquals("check 1", checksLine(failing).detail)
        val held =
            failing.copy(
                checks =
                    failing.checks.map {
                        if (it.state == "failed") it.copy(result = "needs-action") else it
                    }
            )
        assertEquals("Waits for your yes", checksLine(held).title)
        val passing = checksLine(detail(pull(1), listOf("passed", "passed")))
        assertEquals("All 2 checks passed", passing.title)
        assertEquals("", passing.detail)
        assertEquals("No checks", checksLine(detail(pull(1))).title)

        val asked = detail(pull(1), requested = listOf("me"))
        assertEquals("Your review is requested", reviewLine(asked, "me").title)
        assertEquals("No one has approved yet", reviewLine(asked, "me").detail)
        val approved = detail(pull(1, review = "approved"), reviews = listOf("ines"))
        assertEquals("Approved by ines", reviewLine(approved, "me").detail)

        assertEquals(
            "Needs an approval and passing checks",
            mergeLine(detail(pull(1, checks = "failed", review = "required"))).detail,
        )
        val ready = detail(pull(1, mergeable = "clean"), listOf("passed"))
        assertEquals("No review required", reviewLine(detail(pull(1)), null).title)
        assertEquals(
            "Unrecognized check status",
            checksLine(detail(pull(1), listOf("unknown"))).title,
        )
        assertEquals("Checks skipped", checksLine(detail(pull(1), listOf("skipped"))).title)
        val many =
            ready.copy(
                summary =
                    ready.summary.copy(checks = ForgeChecks("passed", ForgeCounts(101, 0, 0, 0))),
                checks = List(100) { ready.checks.single() },
                truncated = true,
            )
        assertEquals("101 passed, 0 failed", checksLine(many).title)
        assertEquals("Ready to merge", mergeLine(many).title)

        val running = mergeLine(detail(pull(1, checks = "pending", mergeable = "clean")))
        assertEquals("Can be merged", running.title)
        assertEquals("Checks are running", running.detail)
        val mine = detail(pull(1, mergeable = "clean"), requested = listOf("me"))
        assertEquals("Your review is asked for", mergeLine(mine, "me").detail)
        assertEquals("Still a draft", mergeLine(detail(pull(1, state = "draft"))).title)
    }

    @Test
    fun theActivityTellsWhatHappenedInOrder() {
        fun commit(who: String, at: Long) =
            ForgeCommit("a".repeat(40), "c$at", ForgePerson(who), at)
        fun note(id: String, at: Long) =
            ForgeComment(id, ForgePerson("ines"), false, null, at, at, "hi", false)
        val thread =
            ForgeThread(
                "t1",
                "a.ts",
                3,
                null,
                "new",
                false,
                false,
                listOf(note("n", 25)),
                false,
                true,
                true,
            )
        val pull =
            detail(pull(1), requested = listOf("me", "ines"))
                .copy(
                    commits = listOf(commit("tomo", 10), commit("tomo", 12), commit("ines", 30)),
                    reviews = listOf(ForgeReview(ForgePerson("ines"), "changes-requested", 20)),
                    threads = listOf(thread),
                )
        val entries = activityEntries(pull, listOf(note("c1", 15)), "me")
        assertEquals(
            listOf(
                ActivityEntry.Pushed("tomo", 2, 12),
                ActivityEntry.Said(note("c1", 15)),
                ActivityEntry.Reviewed(0, pull.reviews.single()),
                ActivityEntry.Discussed(thread),
                ActivityEntry.Pushed("ines", 1, 30),
                ActivityEntry.Asked(listOf("ines"), you = true),
            ),
            entries,
        )
        assertEquals("asked for changes", (entries[2] as ActivityEntry.Reviewed).words())
        assertEquals(
            "Your review is requested, and from ines",
            (entries.last() as ActivityEntry.Asked).words(),
        )
        assertEquals(
            "Review requested from me, ines",
            (activityEntries(pull, emptyList(), "other").last() as ActivityEntry.Asked).words(),
        )
        assertEquals(
            emptyList<ActivityEntry>(),
            activityEntries(detail(pull(2)), emptyList(), "me"),
        )
    }

    @Test
    fun aSharedRepositoryComesFromAConnectionThatIsOnline() {
        val shared = ForgeRepository("github.com", "o", "r")
        fun read(vararg rows: ForgePull) =
            ForgeRead(shared, rows.toList(), emptySet(), "me", 0, null)
        val reads = listOf("kept" to read(pull(1), pull(2)), "other" to read(pull(1)))
        val fromOther = ForgeOverview.merge(reads, ForgeTab.PULLS, null) { it == "other" }
        assertEquals(
            listOf("kept" to "2", "other" to "1"),
            fromOther.map { it.first to it.second.key },
        )
        val offline = ForgeOverview.merge(reads, ForgeTab.PULLS, null) { false }
        assertEquals(
            listOf("kept" to "2", "kept" to "1"),
            offline.map { it.first to it.second.key },
        )
    }

    @Test
    fun repositoriesGroupBeforePriorityAndSharedRowsKeepTheStrongestMark() {
        fun read(name: String?, vararg rows: ForgeRow) =
            ForgeRead(
                name?.let { ForgeRepository("github", "Org", it) },
                rows.toList(),
                setOf("1"),
                "me",
                0,
                null,
            )
        val reads =
            listOf(
                "b" to read("Beta", pull(1)),
                "a" to read("Alpha", pull(4), pull(2, "ME"), pull(4)),
                "c" to read("ALPHA", pull(1), pull(2)),
                "d" to
                    read(null, pull(4).copy(url = "https://github.com/org/alpha/pull/4?tab=files")),
            )
        val rows = ForgeOverview.merge(reads, ForgeTab.PULLS, null) { it == "c" }
        assertEquals(
            listOf("c" to "1", "c" to "2", "a" to "4", "b" to "1"),
            rows.map { it.first to it.second.key },
        )
        assertEquals(
            listOf("Needs your review", "Yours", "Other", "Needs your review"),
            rows.map { it.third },
        )
        val issue = issue(2, "other").copy(url = "https://github.com/ORG/Alpha/issues/2")
        val run = run("queued", null).copy(url = "https://github.com/Org/Alpha/actions/runs/1")
        for ((tab, row) in listOf(ForgeTab.RUNS to run, ForgeTab.ISSUES to issue)) {
            val copies = listOf("a" to read(null, row), "b" to read("alpha", row))
            assertEquals(1, ForgeOverview.merge(copies, tab, null) { true }.size)
        }
        val current =
            listOf("a" to read("alpha", run("completed", "passed")), "b" to read("alpha", run))
        assertEquals(
            listOf("a" to "Earlier"),
            ForgeOverview.merge(current, ForgeTab.RUNS, null) { true }.map { it.first to it.third },
        )
    }

    @Test
    fun scopeIntersectsComputersAndRepositoriesAcrossAddressSpellings() {
        val scope = ForgeScope(setOf("a", "b"), setOf("org/repo", "team/other"))
        val repo = forgeRepository("git@github.com:Org/Repo.git")
        assertEquals("org/repo", repo?.key)
        assertTrue(scope.includes("b", repo))
        assertTrue(scope.includes("a", forgeRepository("https://github.com/team/Other/")))
        assertTrue(!scope.includes("c", repo))
        assertTrue(!scope.includes("b", forgeRepository("org/other")))
        assertTrue(!scope.includes("a", null))
        assertTrue(ForgeScope().includes("a", null))
    }

    @Test
    fun severalProjectsKeepTheChosenSort() {
        fun read(vararg rows: ForgePull) = ForgeRead(null, rows.toList(), emptySet(), "me", 0, null)
        val old = pull(1).copy(createdAt = 30, comments = 5)
        val mid = pull(2).copy(createdAt = 10, comments = 9)
        val new = pull(3).copy(createdAt = 20, comments = 1)
        val reads = listOf("a" to read(old, new), "b" to read(mid))
        fun order(sort: String?) =
            ForgeOverview.merge(reads, ForgeTab.PULLS, sort) { true }.map { it.second.key }
        assertEquals(listOf("3", "2", "1"), order(null))
        assertEquals(listOf("3", "2", "1"), order("updated"))
        assertEquals(listOf("1", "3", "2"), order("created"))
        assertEquals(listOf("2", "1", "3"), order("comments"))
    }

    @Test
    fun checkTimesSayHowLongAndWhen() {
        val hour = 3_600_000L
        val timed =
            detail(pull(1, checks = "failed"))
                .copy(
                    checks =
                        listOf(
                            ForgeCheck("test", "failed", null, null, null, "failed", 0, 180_000),
                            ForgeCheck("lint", "passed", null, null, null, "passed", 0, hour),
                        )
                )
        assertEquals("test, after 3m 00s", checksLine(timed).detail)
        assertEquals("Finished 1h ago", checksLine(timed, 2 * hour).detail)
        val running =
            timed.copy(checks = timed.checks + ForgeCheck("e2e", "pending", null, null, null))
        assertEquals("test, after 3m 00s", checksLine(running, 2 * hour).detail)
    }

    @Test
    fun aKeptPlaceReadsBackAsWritten() {
        val place = ForgePlace("p\n1", "42", ForgeTab.RUNS)
        assertEquals(place, ForgePlace.read(place.write()))
        assertEquals(ForgePlace(), ForgePlace.read(ForgePlace().write()))
        assertEquals(null, ForgePlace.read("not json"))
    }
}
