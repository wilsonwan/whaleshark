package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private fun JsonObject.patch(block: JsonObjectBuilder.() -> Unit) =
    JsonObject(this + buildJsonObject(block))

private fun JsonObject.filePage(prefix: String) = patch {
    val files =
        this@filePage.getValue("items").jsonArray.mapIndexed { index, file ->
            file.jsonObject.patch { put("path", "$prefix/$index") }
        }
    put("items", JsonArray(files))
}

private class Fixture(
    val time: TestScope,
    val id: String = "a/b",
    rows: List<JsonObject> = emptyList(),
) {
    val fake = FakeMachine(time.backgroundScope, listOf(FakeMachine.project(id)) + rows)
    val script = fake.forge
    val actions =
        SessionActions(
            fake,
            { "test" },
            time.backgroundScope,
            StandardTestDispatcher(time.testScheduler),
        )
    lateinit var store: ForgeStore
    val view
        get() = store.state.value

    fun flush() = time.testScheduler.runCurrent()

    fun calls(method: String) =
        fake.calls.filter { it.method == "forge.$method" }.map { it.params.jsonObject }

    suspend fun open(tab: ForgeTab = ForgeTab.ISSUES, item: String? = null) {
        fake.connect()
        flush()
        store = ForgeStore(fake, actions, time.backgroundScope, id, tab, item)
        flush()
    }
}

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ForgeStoreTest {
    @Test
    fun linkedBatchKeepsMissingSiblingAfterIndependentArrival() = runTest {
        val ids = listOf("one", "two")
        val rows = ids.map { id ->
            val row = FakeMachine.session(id, "a/b")
            row.patch {
                put("data", row.getValue("data").jsonObject.patch { put("archivedAt", 1) })
            }
        }
        with(Fixture(this, rows = rows)) {
            script.linked = ids
            open(ForgeTab.PULLS, "42")
            val gate = fake.hold("sessions.get")
            val batch = launch { store.lookupLinked(view) }
            flush()
            val first =
                (actions.get(fake.state.value as Connected, listOf("one")) as SessionResult.Success)
                    .value
            val directory = fake.directory
            assertTrue(
                directory.mergeSessions(first.epoch, directory.snapshot.value.reset, first.sessions)
            )
            assertNotNull(directory.snapshot.value.session("one"))
            assertNull(directory.snapshot.value.session("two"))
            gate.complete(Unit)
            batch.join()
            assertNotNull(directory.snapshot.value.session("two"))
        }
    }

    @Test
    fun watchingRequiresTheDisplayedRepositoryLinkVisitAndForeground() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            assertFalse(store.watchGuard(view, "s")())
            var unlocked = true
            store.foreground { unlocked }
            val eligible = store.watchGuard(view, "s")
            assertTrue(eligible())
            assertFalse(store.watchGuard(view, "another")())
            assertFalse(
                store.watchGuard(
                    view.copy(repository = view.repository!!.copy(owner = "other")),
                    "s",
                )()
            )
            unlocked = false
            assertFalse(eligible())
            unlocked = true
            store.foreground { true }
            assertFalse(eligible())
            val before = store.watchGuard(view, "s")
            store.section(PullTab.Files)
            store.section(PullTab.Overview)
            flush()
            assertFalse(before())
            val old = store.watchGuard(view, "s")
            assertTrue(old())
            store.refresh()
            flush()
            assertFalse(old())
            val fresh = store.watchGuard(view, "s")
            assertTrue(fresh())
            fake.drop()
            assertFalse(fresh())
        }
    }

    @Test
    fun tabsSearchAndNoPolling() = runTest {
        with(Fixture(this)) {
            open()
            assertEquals(
                "a/b",
                calls("issues").single()["target"]!!.jsonObject["project"]!!.jsonPrimitive.content,
            )
            assertEquals("octocat", view.login)
            store.search("one")
            testScheduler.advanceTimeBy(399)
            store.search(" two ")
            testScheduler.advanceTimeBy(399)
            assertEquals(1, calls("issues").size)
            testScheduler.advanceTimeBy(1)
            flush()
            assertEquals(
                JsonPrimitive(" two "),
                calls("issues").last()["filter"]!!.jsonObject["query"],
            )
            store.search("now")
            store.search("now", true)
            store.search("now", true)
            flush()
            assertEquals(3, calls("issues").size)
            store.choices()
            flush()
            assertEquals("bug", view.choices!!.labels.items.single().name)
            store.select(ForgeTab.PULLS)
            flush()
            assertEquals(4, view.list.page!!.items.size)
            store.open(view.list.page!!.items.first().key)
            assertEquals("s", (view.row as ForgePull).sessions.single())
            store.select(ForgeTab.RUNS)
            flush()
            store.open("run/1")
            assertEquals("waiting", (view.row as ForgeRun).status)
            store.search("ignored")
            store.select(ForgeTab.ISSUES)
            flush()
            assertEquals("now", view.list.filter.query)
            val before = fake.calls.size
            testScheduler.advanceTimeBy(3600000)
            flush()
            assertEquals(before, fake.calls.size)
        }
    }

    @Test
    fun pagesCountUnreadableAndReplaceOnRestartOrRepositoryChange() = runTest {
        with(Fixture(this)) {
            val page =
                script.example("issues").patch {
                    put("next", " /? ")
                    put("unreadable", 499)
                }
            script.enqueue("issues", page, page.patch { put("capped", true) })
            open()
            store.more()
            flush()
            assertEquals(JsonPrimitive(" /? "), calls("issues").last()["cursor"])
            assertEquals(998L, view.list.page!!.unreadable)
            assertTrue(view.list.page!!.capped)
            assertNull(view.list.page!!.next)
            store.more()
            flush()
            assertEquals(2, calls("issues").size)
            script.enqueue("issues", page)
            store.refresh()
            flush()
            assertEquals(JsonPrimitive(true), calls("issues").last()["refresh"])
            fake.failNext("forge.issues", "invalid_params", "expired")
            store.more()
            flush()
            assertEquals(5, calls("issues").size)
            assertFalse("cursor" in calls("issues").last())
            assertEquals(0L, view.list.page!!.unreadable)
            val other = page.patch {
                put(
                    "repository",
                    page.getValue("repository").jsonObject.patch { put("name", "new") },
                )
            }
            script.enqueue("issues", page, other, other)
            store.refresh()
            flush()
            store.more()
            flush()
            assertEquals("new", view.repository!!.name)
            assertEquals(1, view.list.page!!.items.size)
            assertFalse("cursor" in calls("issues").last())
        }
    }

    @Test
    fun commentsExpansionRestartAndRelease() = runTest {
        for (count in listOf(200, 201)) with(Fixture(this)) {
            script.commentCount = count
            open(item = "41")
            val detail = view.detail!!
            assertEquals(12, detail.parent!!.number)
            assertEquals(43, detail.subIssueItems.single().number)
            assertTrue(detail.cut)
            assertEquals(
                listOf(null, true, false),
                detail.commentPage.items.take(3).map { it.fromApp },
            )
            fake.failNext("forge.comments", "invalid_params", "expired")
            store.comments()
            flush()
            assertEquals(2, calls("issue").size)
            repeat(5) {
                store.comments()
                flush()
            }
            assertEquals(4, calls("comments").size)
            assertTrue(calls("comments").all { it["kind"] == JsonPrimitive("issue") })
            assertEquals(200, view.detail!!.commentPage.items.size)
            assertEquals(count > 200, view.detail!!.commentPage.next != null)
            assertFalse(view.moreComments)
            store.expand("note_0")
            flush()
            assertFalse(view.expanded!!.cut)
            assertEquals(JsonPrimitive("issue"), calls("comment").single()["kind"])
            store.expand("note_4")
            flush()
            assertEquals("note_4", view.expanded!!.id)
            store.open("43")
            flush()
            assertEquals(43, view.detail!!.number)
            store.back()
            assertNull(view.detail)
            assertNull(view.expanded)
            store.close()
        }
    }

    @Test
    fun retryNeedsSignInAndRateLimitKeepsRows() = runTest {
        with(Fixture(this)) {
            open()
            val before = view.list.page
            fake.failNext("forge.issues", "forge_rate_limited", "wait")
            store.refresh()
            flush()
            assertSame(before, view.list.page)
            assertEquals("wait", view.errors[Part.LIST]?.message)
            testScheduler.advanceTimeBy(3600000)
            assertEquals(2, calls("issues").size)
            fake.failNext("forge.issues", "forge_signed_out", "again")
            store.retry(Part.LIST)
            flush()
            script.enqueue(
                "account",
                script.example("account", 1),
                script.example("account", 2),
                script.example("account").patch { put("login", "new") },
            )
            store.retry(Part.LIST)
            flush()
            assertEquals(JsonPrimitive(true), calls("account").last()["refresh"])
            assertNull(view.login)
            store.retry(Part.ACCOUNT)
            flush()
            assertEquals(3, calls("issues").size)
            store.retry(Part.ACCOUNT)
            flush()
            assertEquals("new", view.login)
            assertEquals(4, calls("issues").size)
        }
    }

    @Test
    fun lateWorkerRepliesAndReusedIds() = runTest {
        with(Fixture(this)) {
            open()
            store.open("41")
            store.back()
            flush()
            assertTrue(calls("issue").isEmpty())
            val held = fake.hold("forge.issue")
            store.open("41")
            flush()
            store.back()
            store.open("43")
            flush()
            held.complete(Unit)
            flush()
            assertEquals(43, view.detail!!.number)
            var ready = 0
            val gate = fake.hold("forge.startText")
            repeat(2) { store.prepare { _, _ -> ready++ } }
            flush()
            assertEquals(1, calls("startText").size)
            store.back()
            gate.complete(Unit)
            flush()
            assertEquals(0, ready)
            fake.drop()
            flush()
            store.refresh()
            assertNotNull(view.list.page)
            fake.connect()
            flush()
            assertEquals(1, calls("issues").size)
            fake.change(FakeMachine.project(id, "Replacement"))
            flush()
            assertTrue(view.retired)
            assertNull(view.list.page)
        }
    }

    @Test
    fun timeoutEpochAndIndependentMachines() = runTest {
        val other = Fixture(this)
        other.open()
        with(Fixture(this)) {
            val gate = fake.hold("forge.issues")
            open()
            testScheduler.advanceTimeBy(44999)
            assertTrue(Part.LIST in view.busy)
            testScheduler.advanceTimeBy(1)
            flush()
            assertNotNull(view.errors[Part.LIST])
            gate.complete(Unit)
            flush()
            assertNull(view.list.page)
            fake.restart()
            flush()
            assertTrue(view.retired)
            assertNotNull(other.view.list.page)
        }
    }

    @Test
    fun accountFailuresAndStaleCursorRestartOnlyOnce() = runTest {
        with(Fixture(this)) {
            val next = script.example("issues").patch { put("next", "cursor") }
            script.enqueue("issues", next)
            open()
            val hold = fake.hold("forge.issues")
            fake.failNext("forge.issues", "invalid_params", "old cursor")
            store.more()
            flush()
            fake.failNext("forge.issues", "invalid_params", "bad filter")
            hold.complete(Unit)
            flush()
            assertEquals(3, calls("issues").size)
            assertEquals("bad filter", view.errors[Part.LIST]!!.message)
            for (code in
                listOf(
                    "not_on_forge",
                    "permission_denied",
                    "unknown_method",
                    "forge_unavailable",
                )) {
                fake.failNext("forge.issues", code, "a".repeat(301))
                store.retry(Part.LIST)
                flush()
                val error = view.errors[Part.LIST]!!
                assertEquals(code, error.code)
                assertTrue(error.message.length <= 300)
            }
            val count = calls("issues").size
            script.enqueue("account", script.example("account", 2))
            store.retry(Part.LIST)
            flush()
            assertEquals(count, calls("issues").size)
            assertNotNull(view.errors[Part.ACCOUNT])
        }
    }

    @Test
    fun staleSearchFailureAndTabReplacement() = runTest {
        with(Fixture(this)) {
            open()
            val old = fake.hold("forge.issues")
            fake.failNext("forge.issues", "not_on_forge", "old")
            store.search("old", true)
            flush()
            store.search("new", true)
            flush()
            store.select(ForgeTab.PULLS)
            store.select(ForgeTab.ISSUES)
            flush()
            old.complete(Unit)
            flush()
            assertTrue(view.errors.isEmpty())
            assertEquals("new", view.list.filter.query)
            assertNotNull(view.list.page)
            val gate = fake.hold("forge.issue")
            store.open("41")
            flush()
            store.close()
            store =
                ForgeStore(fake, actions, time.backgroundScope, id, ForgeTab.ISSUES, "2147483648")
            flush()
            gate.complete(Unit)
            flush()
            assertNull(view.item)
            assertNull(view.detail)
            assertEquals(1, calls("issue").size)
        }
    }

    @Test
    fun mismatchedIssuesAndCommentsNeverReplaceTheSelection() = runTest {
        with(Fixture(this)) {
            script.enqueue("issue", script.example("issue"))
            open(item = "43")
            assertNull(view.detail)
            assertNotNull(view.errors[Part.DETAIL])
            store.retry(Part.DETAIL)
            flush()
            assertEquals(43, view.detail!!.number)
            script.enqueue("comment", script.example("comment"))
            store.expand("note_0")
            flush()
            assertNull(view.expanded)
            assertNotNull(view.errors[Part.EXPAND])
            store.retry(Part.EXPAND)
            flush()
            assertEquals("note_0", view.expanded!!.id)
        }
    }

    @Test
    fun restoredItemsReloadOnlyTheirOwnView() = runTest {
        for ((tab, id) in
            listOf(ForgeTab.PULLS to "42", ForgeTab.ISSUES to "41", ForgeTab.RUNS to "run/1")) {
            with(Fixture(this)) {
                open(tab, id)
                assertEquals(id, view.row?.key)
                assertEquals(if (tab == ForgeTab.ISSUES) 1 else 0, calls("issue").size)
                assertEquals(1, calls(tab.method.name.removePrefix("forge.")).size)
                assertTrue(calls("startText").isEmpty())
                store.close()
            }
        }
    }

    @Test
    fun retryRetiresOutstandingComments() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            fake.failNext("forge.issue", "forge_rate_limited", "wait")
            store.refresh()
            flush()
            val hold = fake.hold("forge.comments")
            store.comments()
            flush()
            assertEquals(1, calls("comments").size)
            script.hostile = "New issue body"
            store.retry(Part.DETAIL)
            flush()
            val fresh = view.detail!!
            assertTrue(fresh.body.startsWith(script.hostile))
            hold.complete(Unit)
            flush()
            assertSame(fresh, view.detail)
            assertFalse(Part.COMMENTS in view.busy)
        }
    }

    @Test
    fun backKeepsListCooldownAndManualRetry() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val rows = view.list.page
            fake.failNext("forge.issues", "forge_rate_limited", "Wait two minutes")
            store.refresh()
            flush()
            store.back()
            testScheduler.advanceTimeBy(3600000)
            assertSame(rows, view.list.page)
            assertEquals("Wait two minutes", view.errors[Part.LIST]?.message)
            assertEquals(2, calls("issues").size)
            store.retry(Part.LIST)
            flush()
            assertEquals(3, calls("issues").size)
            assertTrue(view.errors.isEmpty())
        }
    }

    @Test
    fun accountFailuresUseSafeUtf16Bound() = runTest {
        for (index in 1..2) with(Fixture(this)) {
            val text = "a".repeat(299)
            for ((message, expected) in
                listOf(
                    text + "b" to text + "b",
                    text + "bc" to text + "b",
                    text + "🐋" to text,
                    "a\n\u0000" to "a ?",
                    "z".repeat(500) to "z".repeat(300),
                )) {
                script.enqueue(
                    "account",
                    script.example("account", index).patch { put("message", message) },
                )
                if (calls("account").isEmpty()) open() else store.retry(Part.ACCOUNT)
                flush()
                assertEquals(expected, view.errors[Part.ACCOUNT]?.message)
            }
        }
    }

    @Test
    fun revisionRejectsNavigationDuringBusyPublication() = runTest {
        with(Fixture(this)) {
            open()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                store.state.first { Part.DETAIL in it.busy }
                store.back()
            }
            store.open("41")
            flush()
            assertNull(view.item)
            assertTrue(calls("issue").isEmpty())
            assertNull(view.detail)
        }
    }

    @Test
    fun leavingCancelsTheSuspendedCall() = runTest {
        with(Fixture(this)) {
            fake.connect()
            flush()
            val cancelled = CompletableDeferred<Unit>()
            val link =
                object : MachineLink by fake {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        if (method != "forge.issue") return fake.callOn(connection, method, params)
                        try {
                            awaitCancellation()
                        } finally {
                            cancelled.complete(Unit)
                        }
                    }
                }
            val client =
                SessionActions(
                    link,
                    { "test" },
                    time.backgroundScope,
                    StandardTestDispatcher(testScheduler),
                )
            store = ForgeStore(link, client, time.backgroundScope, id, ForgeTab.ISSUES, "41")
            flush()
            assertFalse(cancelled.isCompleted)
            store.back()
            flush()
            assertTrue(cancelled.isCompleted)
        }
    }

    @Test
    fun partialPageStopsAtTwoHundredComments() = runTest {
        with(Fixture(this)) {
            script.commentCount = 204
            val first = script.answer("forge.issue", buildJsonObject { put("number", 41) })
            val issue = first.getValue("issue").jsonObject
            val page = issue.getValue("commentPage").jsonObject
            script.enqueue(
                "issue",
                first.patch {
                    put(
                        "issue",
                        issue.patch {
                            put(
                                "commentPage",
                                page.patch {
                                    put(
                                        "items",
                                        JsonArray(page.getValue("items").jsonArray.take(4)),
                                    )
                                    put("next", "4")
                                },
                            )
                        },
                    )
                },
            )
            open(item = "41")
            repeat(4) {
                store.comments()
                flush()
            }
            val notes = view.detail!!.commentPage
            assertEquals(200, notes.items.size)
            assertEquals("note_199", notes.items.last().id)
            assertNull(notes.next)
            assertTrue(view.overflow)
            assertFalse(view.moreComments)
        }
    }

    @Test
    fun partialPageStopsAtOneThousandSourceRecords() = runTest {
        with(Fixture(this)) {
            val page = script.example("issues")
            val row = page.getValue("items").jsonArray.first()
            script.enqueue(
                "issues",
                page.patch {
                    put("unreadable", 997)
                    put("next", "a")
                },
                page.patch {
                    put("items", JsonArray(List(3) { row }))
                    put("next", "b")
                },
            )
            open()
            store.more()
            flush()
            assertEquals(3, view.list.page!!.items.size)
            assertNull(view.list.page!!.next)
            assertFalse(view.list.page!!.capped)
        }
    }

    @Test
    fun overlappingFilePagesRestartAtTheFirstPage() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.section(PullTab.Files)
            flush()
            val page = script.example("changedFiles")
            val boundary = page.getValue("items").jsonArray.last()
            script.enqueue("changedFiles", page.patch { put("items", JsonArray(listOf(boundary))) })
            store.moreFiles()
            flush()
            assertEquals(listOf("lib/a", "logo.png"), view.selection.files!!.items.map { it.path })
            assertEquals(
                listOf(null, JsonPrimitive("next-files"), null),
                calls("changedFiles").map { it["cursor"] },
            )
            assertEquals(JsonPrimitive(true), calls("changedFiles").last()["refresh"])
        }
    }

    @Test
    fun repeatedPathsOnAFreshReadStopAfterOneRestart() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val page = script.example("changedFiles")
            val file = page.getValue("items").jsonArray.first()
            val repeated = page.patch { put("items", JsonArray(listOf(file, file))) }
            script.enqueue("changedFiles", repeated, repeated)
            store.section(PullTab.Files)
            flush()
            assertEquals(2, calls("changedFiles").size)
            assertNull(view.selection.files)
            assertTrue(Part.FILES in view.errors)
        }
    }

    @Test
    fun compareOnlyOnServersThatCheckThePull() = runTest {
        with(Fixture(this)) {
            fake.features += "forge-since-look"
            open(ForgeTab.PULLS, "42")
            val page = script.example("changedFiles")
            val file =
                page.getValue("items").jsonArray.first().jsonObject.patch {
                    put("blob", "d".repeat(40))
                }
            script.enqueue("changedFiles", page.patch { put("items", JsonArray(listOf(file))) })
            store.section(PullTab.Files)
            flush()
            assertEquals("d".repeat(40), view.selection.files!!.items.single().blob)
            val comparison = calls("changedFiles").single().getValue("comparison")
            val seen = "e".repeat(40)
            store.openFile("lib/a", seen)
            flush()
            assertEquals(comparison, calls("fileDiff").single()["comparison"])
            assertEquals(JsonPrimitive(seen), calls("fileDiff").single()["since"])
            assertFalse(store.canChoose(view))
            store.refresh()
            flush()
            assertEquals(2, calls("fileDiff").size)
            assertEquals(JsonPrimitive(seen), calls("fileDiff").last()["since"])
            assertEquals(seen, view.selection.since)
            store.openFile("lib/a")
            flush()
            assertNull(view.selection.since)
            assertFalse("since" in calls("fileDiff").last())
            val diff = script.example("fileDiff")
            script.enqueue("fileDiff", diff.patch { put("fallback", "history") })
            store.openFile("lib/a", seen)
            flush()
            assertNull(view.selection.since)
            assertEquals("history", view.selection.diff!!.fallback)
        }
    }

    @Test
    fun anOlderServerGetsOnlyTheWholeFileRequest() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.section(PullTab.Files)
            flush()
            assertFalse("comparison" in calls("changedFiles").single())
            store.openFile("lib/a", "e".repeat(40))
            flush()
            assertFalse("since" in calls("fileDiff").single())
            assertNull(view.selection.since)
        }
    }

    @Test
    fun pullConversationFilesAndProposal() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val pull = view.selection.pull!!
            assertTrue(pull.viewer.canMerge)
            assertFalse(pull.viewer.canReview)
            assertTrue(pull.threads.first().canReply)
            assertEquals("s", pull.summary.sessions.single())
            assertTrue(calls("changedFiles").isEmpty())
            repeat(4) {
                store.comments()
                flush()
            }
            assertEquals(200, view.commentPage!!.items.size)
            assertFalse(view.moreComments)
            store.expand("note_0")
            flush()
            assertFalse(view.expanded!!.cut)
            var text = ""
            var from: StartedFrom? = null
            store.prepare { started, item ->
                text = started
                from = item
            }
            flush()
            assertEquals(JsonPrimitive("pullRequest"), calls("startText").single()["kind"])
            assertEquals(StartedFrom(true, pull.summary.number), from)
            assertTrue(text.contains("~~~forge-quote"))
            store.section(PullTab.Files)
            flush()
            assertTrue(calls("fileDiff").isEmpty())
            val page = script.example("changedFiles")
            script.enqueue("changedFiles", page.filePage("more").patch { put("next", JsonNull) })
            store.moreFiles()
            flush()
            assertEquals(JsonPrimitive("next-files"), calls("changedFiles").last()["cursor"])
            assertEquals(2L, view.selection.files!!.unreadable)
            assertNull(view.selection.files!!.next)
            val gate = fake.hold("forge.fileDiff")
            store.openFile("lib/a")
            flush()
            assertEquals(JsonPrimitive("lib/a"), calls("fileDiff").single()["path"])
            store.back()
            gate.complete(Unit)
            flush()
            assertNull(view.selection.diff)
            store.openFile("lib/a")
            flush()
            assertEquals("src/a", view.selection.diff!!.diff.oldPath)
            store.back()
            assertEquals(PullTab.Files, view.selection.section)
            store.back()
            assertNull(view.selection.pull)
        }
    }

    @Test
    fun redirectsOnlyForExactNumberAndOnce() = runTest {
        for (tab in listOf(ForgeTab.ISSUES, ForgeTab.PULLS)) with(Fixture(this)) {
            val issue = tab == ForgeTab.ISSUES
            val method = if (issue) "forge.issue" else "forge.pullRequest"
            val message = if (issue) "is a pull request." else "is an issue."
            fake.failNext(method, "not_found", "#43 $message")
            open(tab, "42")
            assertNull(view.wrongKind)
            fake.failNext(method, "not_found", "#42 $message")
            store.retry(Part.DETAIL)
            flush()
            assertNotNull(view.wrongKind)
            fake.failNext(
                if (issue) "forge.pullRequest" else "forge.issue",
                "not_found",
                if (issue) "#42 is an issue." else "#42 is a pull request.",
            )
            store.switchKind()
            flush()
            assertNull(view.wrongKind)
            assertNotEquals(tab, view.tab)
        }
    }

    @Test
    fun fileCursorAndThreeThousandSourceRecords() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.section(PullTab.Files)
            flush()
            fake.failNext("forge.changedFiles", "invalid_params", "expired")
            store.moreFiles()
            flush()
            assertEquals(3, calls("changedFiles").size)
            assertFalse("cursor" in calls("changedFiles").last())
            assertEquals(JsonPrimitive(true), calls("changedFiles").last()["refresh"])
            val page = script.example("changedFiles")
            repeat(30) { i ->
                script.enqueue(
                    "changedFiles",
                    page.filePage("page-$i").patch {
                        put("next", "$i")
                        put("unreadable", 98)
                    },
                )
                store.moreFiles()
                flush()
            }
            val files = view.selection.files!!
            assertEquals(3000L, files.unreadable + files.items.size)
            assertNull(files.next)
            assertTrue(files.filesCapped)
        }
    }

    @Test
    fun coordinatesIncludeBothSidesButNeverMoveThreads() {
        val hunk =
            Hunk(
                5,
                10,
                listOf(
                    DiffLine(LineKind.REMOVED, "x"),
                    DiffLine(LineKind.CONTEXT, "y"),
                    DiffLine(LineKind.ADDED, "z"),
                ),
            )
        val file = FileChange(ChangeKind.RENAMED, "lib/a", "src/a", false, listOf(hunk), 0)
        val thread =
            ForgeThread("id", "lib/a", 10, 8, "new", false, false, emptyList(), false, false, false)
        val old = thread.copy(line = 6, side = "old")
        val rows =
            file.rows(
                listOf(
                    thread,
                    old,
                    thread.copy(path = "src/a"),
                    thread.copy(outdated = true),
                    thread.copy(line = null),
                    thread.copy(line = 99),
                )
            )
        assertEquals(listOf(5L, 6L, null), rows.map { it.old })
        assertEquals(listOf(null, 10L, 11L), rows.map { it.new })
        assertEquals(listOf(old, thread), rows.flatMap { it.threads })
        assertEquals(8L, rows[1].threads.last().startLine)
    }

    @Test
    fun shortPagesEvictBothEndsAndJumpOutsideWindow() = runTest {
        with(Fixture(this)) {
            script.logSize = 50000
            script.rangeLimit = 137
            open(ForgeTab.RUNS, "1001")
            assertTrue(calls("log").isEmpty())
            assertEquals(JsonPrimitive("1001"), calls("run").single()["run"])
            store.openLog("2001")
            flush()
            val first = calls("log").single()
            assertEquals(JsonPrimitive(-200), first["from"])
            assertEquals(JsonPrimitive(200), first["count"])
            fun window() = view.selection.log!!.page!!.lines
            assertEquals(49864L, window().first().line)
            repeat(6) {
                store.earlier()
                flush()
            }
            assertEquals((43864L..48863L).toList(), window().map { it.line })
            store.later()
            flush()
            assertEquals((44001L..49000L).toList(), window().map { it.line })
            assertTrue(window().last().cut)
            assertEquals(12L, view.selection.log!!.page!!.dropped)
            script.rangeLimit = 0
            store.earlier()
            flush()
            assertTrue(Part.LOG in view.errors)
            assertEquals(44001L, window().first().line)
            script.rangeLimit = 2000
            val hits =
                script.example("logSearch").patch {
                    put("matches", JsonArray(listOf(JsonPrimitive(45000), JsonPrimitive(1))))
                    put("more", true)
                }
            script.enqueue("logSearch", hits)
            store.query(" literal.* ")
            store.find()
            flush()
            assertEquals(JsonPrimitive(" literal.* "), calls("logSearch").single()["text"])
            assertTrue(view.selection.log!!.hits!!.more)
            val count = calls("log").size
            store.jump(0)
            flush()
            assertEquals(count, calls("log").size)
            assertEquals(45000L, view.selection.log!!.focus)
            store.jump(1)
            flush()
            assertEquals((1L..200L).toList(), window().map { it.line })
            assertEquals(1L, view.selection.log!!.focus)
            store.refresh()
            flush()
            assertNull(view.selection.log!!.hits)
            assertEquals(JsonPrimitive(true), calls("log").last()["refresh"])
            assertEquals(50000L, window().last().line)
        }
    }

    @Test
    fun aHeldCheckOpensItsRunWithoutAJob() = runTest {
        with(Fixture(this)) {
            val checks =
                script
                    .example("pullRequest")
                    .getValue("pullRequest")
                    .jsonObject
                    .getValue("checks")
                    .jsonObject
            val item = checks.getValue("items").jsonArray.single().jsonObject
            pull {
                put(
                    "checks",
                    checks.patch {
                        putJsonArray("items") {
                            add(
                                JsonObject(item - "run" - "job").patch {
                                    put("result", "needs-action")
                                    put("approvalRun", "1001")
                                }
                            )
                        }
                    },
                )
            }
            open(ForgeTab.PULLS, "42")
            store.check(view.selection.pull!!.checks.single())
            flush()
            assertEquals("1001", view.selection.run!!.summary.id)
            assertNull(view.selection.requestedJob)
            assertTrue(calls("log").isEmpty())
        }
    }

    @Test
    fun rerunningACheckKeepsThePullRequestOnTheReadAndWrite() = runTest {
        with(Fixture(this)) {
            fake.features += "forge-check-run"
            val run = script.example("run")
            script.enqueue(
                "run",
                run.patch {
                    put(
                        "run",
                        getRun(run).patch {
                            put("canRerun", true)
                            put("result", "failed")
                        },
                    )
                },
            )
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            store.check(view.selection.pull!!.checks.single(), CheckFollow.RERUN)
            flush()
            assertEquals(JsonPrimitive(42), calls("run").first()["pullRequest"])
            assertEquals(JsonPrimitive(42), calls("rerunRun").single()["pullRequest"])
        }
    }

    @Test
    fun checkUsesExactPairAndKeepsMissingJob() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val check = view.selection.pull!!.checks.single()
            store.check(check.copy(run = null, job = null))
            flush()
            assertTrue(calls("run").isEmpty())
            val result = script.example("run")
            script.enqueue(
                "run",
                result.patch {
                    put(
                        "run",
                        getRun(result).patch {
                            put("jobs", JsonArray(emptyList()))
                            put("jobsMore", 2)
                        },
                    )
                },
            )
            store.check(check)
            flush()
            assertEquals(2L, view.selection.run!!.jobsMore)
            assertEquals("2001", view.selection.requestedJob)
            assertTrue(calls("log").isEmpty())
            store.openLog("2001")
            flush()
            assertEquals(JsonPrimitive("2001"), calls("log").single()["job"])
            store.back()
            store.back()
            assertNotNull(view.selection.pull)
            assertNull(view.selection.run)
        }
    }

    @Test
    fun lateSearchJumpAndLogAfterBackNeverRestoreFocus() = runTest {
        with(Fixture(this)) {
            script.logSize = 50000
            open(ForgeTab.RUNS, "1001")
            val first = fake.hold("forge.log")
            store.openLog("2001")
            flush()
            store.back()
            store.openLog("2001")
            flush()
            first.complete(Unit)
            flush()
            val gate = fake.hold("forge.logSearch")
            store.query("old")
            store.find()
            flush()
            store.query("new")
            store.query("old")
            gate.complete(Unit)
            flush()
            assertNull(view.selection.log!!.hits)
            store.find()
            flush()
            val jump = fake.hold("forge.log")
            store.jump(0)
            flush()
            store.query("new")
            jump.complete(Unit)
            flush()
            assertNull(view.selection.log!!.focus)
            assertEquals(50000L, view.selection.log!!.page!!.lines.last().line)
            val pending = fake.hold("forge.logSearch")
            store.find()
            flush()
            testScheduler.advanceTimeBy(134999)
            flush()
            assertTrue(Part.MATCHES in view.busy)
            testScheduler.advanceTimeBy(1)
            flush()
            assertTrue(Part.MATCHES in view.errors)
            pending.complete(Unit)
            store.back()
            flush()
            assertNull(view.selection.log)
        }
    }

    private fun getRun(result: JsonObject) = result.getValue("run").jsonObject

    @Test
    fun emptyUnavailableAndChangedAttempt() = runTest {
        val other = Fixture(this)
        other.open(ForgeTab.RUNS, "1001")
        with(Fixture(this)) {
            open(ForgeTab.RUNS, "1001")
            fake.failNext(
                "forge.log",
                "not_found",
                "This job has no log yet. It appears once the job finishes.",
            )
            store.openLog("2001")
            flush()
            assertTrue(view.errors[Part.LOG]!!.message.contains("finishes"))
            script.logSize = 0
            store.retry(Part.LOG)
            flush()
            assertEquals(0L, view.selection.log!!.page!!.total)
            assertTrue(view.selection.log!!.page!!.lines.isEmpty())
            val held = fake.hold("forge.log")
            store.openLog("2001")
            flush()
            val result = script.example("run")
            script.enqueue(
                "run",
                result.patch {
                    put(
                        "run",
                        getRun(result).patch {
                            put("attempt", 3)
                            put("jobs", JsonArray(emptyList()))
                        },
                    )
                },
            )
            store.refresh()
            flush()
            held.complete(Unit)
            flush()
            assertNull(view.selection.log)
            assertEquals(3L, view.selection.run!!.summary.attempt)
            assertEquals(2L, other.view.selection.run!!.summary.attempt)
            assertTrue(other.calls("log").isEmpty())
            assertEquals(3, calls("log").size)
            testScheduler.advanceTimeBy(300000)
            flush()
            assertEquals(2, calls("run").size)
        }
    }

    @Test
    fun replacementHeadAndReconnectInvalidateFilesAndSearch() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.section(PullTab.Files)
            flush()
            val pending = fake.hold("forge.fileDiff")
            store.openFile("lib/a")
            flush()
            val pr = script.example("pullRequest")
            script.enqueue(
                "pullRequest",
                pr.patch {
                    put(
                        "pullRequest",
                        pr.getValue("pullRequest").jsonObject.patch {
                            put("headCommit", "b".repeat(40))
                        },
                    )
                },
            )
            store.refresh()
            flush()
            pending.complete(Unit)
            flush()
            assertNull(view.selection.path)
            assertNull(view.selection.diff)
            assertEquals(1, calls("fileDiff").size)
            store.section(PullTab.Activity)
            store.check(view.selection.pull!!.checks.single())
            flush()
            store.openLog("2001")
            flush()
            val query = fake.hold("forge.logSearch")
            store.query("x".repeat(200))
            store.query("y".repeat(201))
            store.find()
            flush()
            assertEquals(JsonPrimitive("x".repeat(200)), calls("logSearch").single()["text"])
            fake.drop()
            flush()
            fake.connect()
            flush()
            query.complete(Unit)
            flush()
            assertNull(view.selection.log!!.hits)
            store.find()
            flush()
            assertEquals(1, calls("logSearch").size)
        }
    }

    @Test
    fun retryAfterSignInCannotReopenJobAfterBack() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.RUNS, "1001")
            fake.failNext("forge.log", "forge_signed_out", "sign in")
            store.openLog("2001")
            flush()
            val held = fake.hold("forge.account")
            store.retry(Part.LOG)
            flush()
            store.back()
            held.complete(Unit)
            flush()
            assertNull(view.selection.log)
            assertEquals(1, calls("log").size)
        }
    }

    @Test
    fun signOutRetiresExpansionAndProposalUntilItemReloads() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            fake.failNext("forge.comments", "forge_signed_out", "Sign in")
            store.comments()
            flush()
            val note = fake.hold("forge.comment")
            val start = fake.hold("forge.startText")
            var proposed = false
            store.expand("note_0")
            store.prepare { _, _ -> proposed = true }
            flush()
            assertTrue(view.busy.containsAll(listOf(Part.START, Part.EXPAND)))
            script.enqueue("account", script.example("account", 1))
            store.retry(Part.COMMENTS)
            flush()
            assertNull(view.login)
            assertNotNull(view.errors[Part.ACCOUNT])
            note.complete(Unit)
            start.complete(Unit)
            flush()
            assertNull(view.expanded)
            assertFalse(proposed)
            assertTrue(view.busy.isEmpty())
            store.comments()
            store.expand("note_0")
            store.prepare { _, _ -> fail() }
            flush()
            val reload = fake.hold("forge.pullRequest")
            store.retry(Part.ACCOUNT)
            flush()
            assertEquals(2, calls("pullRequest").size)
            assertEquals(JsonPrimitive(true), calls("pullRequest").last()["refresh"])
            store.comments()
            store.expand("note_0")
            store.prepare { _, _ -> fail() }
            flush()
            assertEquals(1, calls("comments").size)
            assertEquals(1, calls("comment").size)
            assertEquals(1, calls("startText").size)
            reload.complete(Unit)
            flush()
            store.expand("note_0")
            store.prepare { _, _ -> proposed = true }
            flush()
            assertNotNull(view.expanded)
            assertTrue(proposed)
        }
    }

    @Test
    fun enteringDiffOrRunCancelsStartEvenAfterBack() = runTest {
        for (file in listOf(true, false)) for (back in listOf(true, false)) with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.section(if (file) PullTab.Files else PullTab.Activity)
            flush()
            val held = fake.hold("forge.startText")
            var opened = 0
            store.prepare { _, _ -> opened++ }
            flush()
            store.prepare { _, _ -> opened++ }
            flush()
            assertEquals(1, calls("startText").size)
            assertEquals(0, opened)
            if (file) store.openFile("lib/a")
            else store.check(view.selection.pull!!.checks.single())
            flush()
            if (back) store.back()
            held.complete(Unit)
            flush()
            assertEquals(0, opened)
            assertFalse(Part.START in view.busy)
            if (!back) store.back()
            store.prepare { _, _ -> opened++ }
            flush()
            assertEquals(1, opened)
        }
    }

    @Test
    fun earlierRetryDiscardsIncompletePrefixAndBoundsPendingLines() = runTest {
        with(Fixture(this)) {
            script.logSize = 50000
            open(ForgeTab.RUNS, "1001")
            store.openLog("2001")
            flush()
            repeat(5) {
                store.earlier()
                flush()
            }
            fun lines() = view.selection.log!!.page!!.lines
            assertEquals(5000, lines().size)
            val first = lines().first().line
            val prefix =
                script.answer(
                    "forge.log",
                    buildJsonObject {
                        put("from", first - 1000)
                        put("count", 999)
                    },
                )
            script.enqueue("log", prefix, script.example("log"))
            fake.hold("forge.log").complete(Unit)
            val last = fake.hold("forge.log")
            store.earlier()
            flush()
            assertEquals(first - 1, calls("log").last().getValue("from").jsonPrimitive.long)
            val held = lines().size
            last.complete(Unit)
            flush()
            assertNotNull(view.errors[Part.LOG])
            assertEquals(first, lines().first().line)
            store.retry(Part.LOG)
            flush()
            assertEquals(first - 1000, calls("log").last().getValue("from").jsonPrimitive.long)
            assertEquals(4001, held)
            assertEquals(5000, lines().size)
            assertEquals(first - 1000, lines().first().line)
        }
    }

    @Test
    fun rejectMismatchedPullFileCheckRunAndJob() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.example("pullRequest"))
            open(ForgeTab.PULLS, "43")
            assertNull(view.selection.pull)
            assertNotNull(view.errors[Part.DETAIL])
            store.retry(Part.DETAIL)
            flush()
            assertEquals(43, view.selection.pull!!.summary.number)
            store.section(PullTab.Files)
            flush()
            store.openFile("absent")
            flush()
            assertTrue(calls("fileDiff").isEmpty())
            store.openFile("logo.png")
            flush()
            assertNull(view.selection.diff)
            assertNotNull(view.errors[Part.DIFF])
            store.back()
            store.section(PullTab.Activity)
            val check = view.selection.pull!!.checks.single()
            store.check(check.copy(job = "2002"))
            flush()
            assertTrue(calls("run").isEmpty())
            val result = script.example("run")
            script.enqueue(
                "run",
                result.patch { put("run", getRun(result).patch { put("id", "1002") }) },
            )
            store.check(check)
            flush()
            assertNull(view.selection.run)
            assertNotNull(view.errors[Part.RUN])
            store.retry(Part.RUN)
            flush()
            assertEquals("1001", view.selection.run!!.summary.id)
            store.openLog("2002")
            flush()
            assertTrue(calls("log").isEmpty())
            assertNull(view.selection.log)
        }
    }

    @Test
    fun refuseDiscontinuousAndResizedLogPages() = runTest {
        with(Fixture(this)) {
            script.logSize = 50000
            open(ForgeTab.RUNS, "1001")
            store.openLog("2001")
            flush()
            val original = view.selection.log!!.page!!
            store.later()
            store.find()
            flush()
            assertEquals(1, calls("log").size)
            assertTrue(calls("logSearch").isEmpty())
            val page =
                script.answer(
                    "forge.log",
                    buildJsonObject {
                        put("from", 48801)
                        put("count", 2)
                    },
                )
            val lines = page.getValue("lines").jsonArray
            for (bad in
                listOf(
                    page.patch { put("total", 49999) },
                    page.patch { put("lines", JsonArray(listOf(lines.first(), lines.first()))) },
                    page.patch {
                        put(
                            "lines",
                            JsonArray(
                                listOf(
                                    lines.first(),
                                    lines.last().jsonObject.patch { put("line", 48803) },
                                )
                            ),
                        )
                    },
                    page.patch { put("lines", JsonArray(listOf(lines.last()))) },
                )) {
                val count = calls("log").size
                script.enqueue("log", bad)
                store.earlier()
                flush()
                assertEquals(count + 1, calls("log").size)
                assertNotNull(view.errors[Part.LOG])
                assertSame(original, view.selection.log!!.page)
            }
            val earlier = fake.hold("forge.log")
            store.earlier()
            flush()
            store.earlier()
            flush()
            assertTrue(Part.LOG in view.busy)
            earlier.complete(Unit)
            flush()
            assertEquals(48801L, view.selection.log!!.page!!.lines.first().line)
            store.query("one")
            store.find()
            flush()
            store.jump(0)
            flush()
            assertEquals(1L, view.selection.log!!.page!!.lines.first().line)
            val count = calls("log").size
            store.earlier()
            flush()
            assertEquals(count, calls("log").size)
            val later = fake.hold("forge.log")
            store.later()
            flush()
            store.later()
            flush()
            assertEquals(count + 1, calls("log").size)
            store.find()
            flush()
            assertFalse(Part.LOG in view.busy)
            later.complete(Unit)
            flush()
            assertEquals(200L, view.selection.log!!.page!!.lines.last().line)
            val account = fake.hold("forge.account")
            store.refresh()
            assertEquals(JobLog("2001"), view.selection.log)
            account.complete(Unit)
            flush()
            assertEquals(50000L, view.selection.log!!.page!!.lines.last().line)
        }
    }

    @Test
    fun changingJobAndLeavingRunDiscardPendingReads() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val check = view.selection.pull!!.checks.single()
            val run = fake.hold("forge.run")
            store.check(check)
            flush()
            assertTrue(Part.RUN in view.busy)
            store.back()
            assertFalse(Part.RUN in view.busy)
            run.complete(Unit)
            flush()
            assertNull(view.selection.run)
            val result = script.example("run")
            val original = getRun(result)
            val job = original.getValue("jobs").jsonArray.first().jsonObject
            script.enqueue(
                "run",
                result.patch {
                    put(
                        "run",
                        original.patch {
                            put("jobs", JsonArray(listOf(job, job.patch { put("id", "2002") })))
                        },
                    )
                },
            )
            store.check(check)
            flush()
            val pending = fake.hold("forge.log")
            store.openLog("2001")
            flush()
            script.logSize = 50
            store.openLog("2002")
            flush()
            pending.complete(Unit)
            flush()
            assertEquals("2002", view.selection.log!!.job)
            assertEquals(50L, view.selection.log!!.page!!.total)
            val search = fake.hold("forge.logSearch")
            store.query("output")
            store.find()
            flush()
            store.back()
            assertFalse(Part.MATCHES in view.busy)
            store.openLog("2001")
            flush()
            search.complete(Unit)
            flush()
            assertNull(view.selection.log!!.hits)
            val log = fake.hold("forge.log")
            store.openLog("2002")
            flush()
            store.back()
            assertFalse(Part.LOG in view.busy)
            log.complete(Unit)
            flush()
            assertNull(view.selection.log)
        }
    }

    @Test
    fun expiredFileCursorReplacesOnlyFilesAndDoesNotLoop() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val pull = view.selection.pull
            store.section(PullTab.Files)
            flush()
            val page = script.example("changedFiles")
            script.enqueue(
                "changedFiles",
                page.patch {
                    put("items", JsonArray(emptyList()))
                    put("next", JsonNull)
                    put("unreadable", 7)
                },
            )
            fake.failNext("forge.changedFiles", "invalid_params", "old cursor")
            store.moreFiles()
            flush()
            assertSame(pull, view.selection.pull)
            assertEquals(1, calls("pullRequest").size)
            assertEquals(ChangedFiles(emptyList(), null, true, 7), view.selection.files)
            assertEquals(
                listOf(null, JsonPrimitive("next-files"), null),
                calls("changedFiles").map { it["cursor"] },
            )
            store.moreFiles()
            flush()
            assertEquals(3, calls("changedFiles").size)
        }
    }

    @Test
    fun workerRequiresEligibilityAndExactConnection() = runTest {
        with(Fixture(this)) {
            fake.connect()
            flush()
            val source = fake.state.value as Connected
            var dispatches = 0
            val link =
                object : MachineLink by fake {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        dispatches++
                        return fake.callOn(connection, method, params)
                    }
                }
            val client =
                SessionActions(
                    link,
                    { "test" },
                    time.backgroundScope,
                    StandardTestDispatcher(testScheduler),
                )
            assertTrue(client.forge(source, forgeAccount()) { false } is SessionResult.Failure)
            assertTrue(
                client.forge(source.copy(), forgeAccount()) { true } is SessionResult.Failure
            )
            assertEquals(0, dispatches)
            assertTrue(client.forge(source, forgeAccount()) { true } is SessionResult.Success)
            assertEquals(1, dispatches)
        }
    }

    @Test
    fun rejectReplacedLinkBeforeDispatchAndAfterReply() = runTest {
        for (before in listOf(true, false)) with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val connection = fake.state.value as Connected
            var accepted = false
            if (before) {
                fake.disconnect(connection.copy(connectionNumber = 55))
                store.refresh()
                assertTrue(view.busy.isEmpty())
            } else {
                backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                    store.state.first { Part.START in it.busy }
                    store.state.first { Part.START !in it.busy }
                    fake.disconnect(connection.copy(connectionNumber = 55))
                }
                store.prepare { _, _ -> accepted = true }
            }
            flush()
            assertFalse(accepted)
            assertNull(view.login)
            assertEquals(1, calls("account").size)
            assertEquals(if (before) 0 else 1, calls("startText").size)
        }
    }

    @Test
    fun returningToSameItemDuringCompletionRetiresOldCall() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val version = view.version
            var accepted = false
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                store.state.first { Part.START in it.busy }
                store.state.first { Part.START !in it.busy }
                store.back()
                store.open("42")
            }
            store.prepare { _, _ -> accepted = true }
            flush()
            assertFalse(accepted)
            assertTrue(view.version > version)
            assertEquals(42, view.selection.pull!!.summary.number)
            assertEquals(2, calls("pullRequest").size)
        }
    }

    @Test
    fun projectMustStillMatchAtSchedulingDispatchAndCompletion() = runTest {
        for (stage in listOf("schedule", "dispatch", "complete")) with(Fixture(this)) {
            fake.connect()
            val other =
                FakeMachine(time.backgroundScope, listOf(FakeMachine.project(id, "Replacement")))
            other.connect()
            flush()
            var changed = false
            val link =
                object : MachineLink by fake {
                    override val directory
                        get() = if (changed) other.directory else fake.directory
                }
            val client =
                SessionActions(
                    link,
                    { "test" },
                    time.backgroundScope,
                    StandardTestDispatcher(testScheduler),
                )
            store = ForgeStore(link, client, time.backgroundScope, id, ForgeTab.PULLS, "42")
            flush()
            var proposed = false
            if (stage == "schedule") {
                changed = true
                store.refresh()
                assertTrue(view.busy.isEmpty())
            } else {
                if (stage == "complete")
                    backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                        store.state.first { Part.START in it.busy }
                        store.state.first { Part.START !in it.busy }
                        changed = true
                    }
                store.prepare { _, _ -> proposed = true }
                if (stage == "dispatch") backgroundScope.launch { changed = true }
            }
            flush()
            assertFalse(store.current())
            assertFalse(proposed)
            assertEquals(stage, if (stage == "complete") 1 else 0, calls("startText").size)
            store.close()
        }
    }

    @Test
    fun cancellingStartDuringCompletionPreventsDelivery() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.section(PullTab.Files)
            flush()
            var accepted = false
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                store.state.first { Part.START in it.busy }
                store.state.first { Part.START !in it.busy }
                store.openFile("lib/a")
            }
            store.prepare { _, _ -> accepted = true }
            flush()
            assertNotNull(view.selection.diff)
            assertFalse(accepted)
            store.prepare { _, _ -> fail() }
            flush()
            assertEquals(1, calls("startText").size)
        }
    }

    private fun Fixture.form(
        action: ForgeOperation,
        change: ForgeForm.() -> ForgeForm = { this },
    ): ForgeForm {
        store.foreground { true }
        store.begin(action, view)
        val original = checkNotNull(view.form)
        store.update(original, original.change())
        return checkNotNull(view.form)
    }

    @Test
    fun writesApplyToSyntheticIssuesAndReadBackOnce() = runTest {
        with(Fixture(this)) {
            open()
            val create = form(ForgeOperation.CREATE) { copy(title = "  New  ", body = "raw") }
            repeat(2) { store.submit(create) }
            flush()
            val sent = calls("createIssue").single()
            assertEquals(JsonPrimitive("a/b"), sent["target"]!!.jsonObject["project"])
            assertEquals(JsonPrimitive("octocat"), sent["login"])
            assertEquals(script.example("issue")["repository"], sent["repository"])
            for (key in listOf("labels", "assignees")) assertEquals(
                JsonArray(emptyList()),
                sent[key],
            )
            for (key in listOf("parent", "milestone")) assertEquals(JsonNull, sent[key])
            assertEquals("100", view.item)
            assertEquals("New", view.detail!!.title)
            assertEquals("raw", view.detail!!.body)
            assertEquals(1, calls("issue").size)
            val version = view.detail!!.updatedAt
            fun send(action: ForgeOperation, change: ForgeForm.() -> ForgeForm) {
                val draft = form(action, change)
                store.submit(draft)
                flush()
                assertNull(view.form)
            }
            send(ForgeOperation.EDIT) { copy(title = "Edit") }
            assertFalse("body" in calls("editIssue").single())
            assertEquals(JsonPrimitive(version), calls("editIssue").single()["expectedUpdatedAt"])
            assertEquals("Edit", view.detail!!.title)
            send(ForgeOperation.COMMENT) { copy(body = "note") }
            assertTrue(view.commentPage!!.items.first().body.startsWith("note"))
            send(ForgeOperation.LABELS) { copy(labels = listOf("x")) }
            assertEquals("x", view.detail!!.labels.single().name)
            send(ForgeOperation.ASSIGNEES) { copy(assignees = listOf("me")) }
            assertEquals("me", view.detail!!.assignees.single().login)
            send(ForgeOperation.MILESTONE) { copy(milestone = "8") }
            assertEquals(8, view.detail!!.milestone!!.number)
            send(ForgeOperation.ADD) { copy(related = "7") }
            assertTrue(view.detail!!.subIssueItems.any { it.number == 7 })
            store.begin(ForgeOperation.REMOVE, view, 7)
            val remove = view.question!!
            repeat(2) { store.confirm(remove) }
            flush()
            assertEquals(1, calls("removeSubIssue").size)
            assertFalse(view.detail!!.subIssueItems.any { it.number == 7 })
            val close =
                form(ForgeOperation.CLOSE) {
                    copy(body = "done", reason = "duplicate", related = "12")
                }
            store.submit(close)
            assertTrue(calls("setIssueState").isEmpty())
            store.confirm(view.question!!)
            flush()
            assertEquals("closed", view.detail!!.state)
            assertEquals(JsonPrimitive(12), calls("setIssueState").single()["duplicateOf"])
            assertEquals(1, calls("addComment").size)
            val shown = view
            repeat(2) {
                store.begin(ForgeOperation.REOPEN, shown)
                flush()
            }
            assertEquals("open", view.detail!!.state)
            assertEquals(
                setOf("number", "state", "repository", "target", "login"),
                calls("setIssueState").last().keys,
            )
            assertEquals(2, calls("setIssueState").size)
            assertTrue(store.work.drafts.value.isEmpty())
        }
    }

    @Test
    fun heldCreationNeverStealsFocusAcrossFilterBackAndReopening() = runTest {
        for (change in listOf("filter", "return", "reopen", "newer")) with(Fixture(this)) {
            open()
            val hold = fake.hold("forge.createIssue")
            val draft = form(ForgeOperation.CREATE) { copy(title = "first") }
            store.submit(draft)
            flush()
            assertTrue(store.work.pending.value.isNotEmpty())
            store.submit(draft)
            when (change) {
                "filter" -> store.search("later", true)
                "return" -> {
                    store.cancelForm()
                    store.select(ForgeTab.RUNS)
                    store.select(ForgeTab.ISSUES)
                }
                "reopen" -> {
                    val work = store.work
                    store.close()
                    store =
                        ForgeStore(
                            fake,
                            actions,
                            time.backgroundScope,
                            id,
                            ForgeTab.ISSUES,
                            work = work,
                        )
                    store.foreground { true }
                }
                else -> store.update(draft, draft.copy(title = "newer"))
            }
            flush()
            store.begin(ForgeOperation.CREATE, view)
            hold.complete(Unit)
            flush()
            assertNull(view.item)
            assertEquals(1, calls("createIssue").size)
            if (change == "newer") assertEquals("newer", view.form!!.title)
            assertTrue(view.stale)
            store.refresh()
            flush()
            assertEquals(1, calls("createIssue").size)
        }
    }

    @Test
    fun workerRejectsChangedTermsBeforeDispatch() = runTest {
        for (change in
            listOf(
                "item",
                "return",
                "machine",
                "project",
                "epoch",
                "connection",
                "background",
                "edit",
                "filter",
                "account",
                "repository",
                "sign-out",
            )) with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.COMMENT) { copy(body = "first") }
            store.submit(draft)
            when (change) {
                "item" -> store.open("42")
                "return" -> {
                    store.open("42")
                    store.open("41")
                }
                "machine" -> store.close()
                "project" -> fake.change(FakeMachine.project(id, "other"))
                "epoch" -> fake.restart()
                "connection" -> {
                    fake.drop()
                    fake.connect()
                }
                "background" -> {
                    store.foreground(null)
                    store.foreground { true }
                }
                "edit" -> store.update(draft, draft.copy(body = "changed"))
                "filter" -> store.search("other", true)
                "account" -> {
                    script.enqueue(
                        "account",
                        script.example("account").patch { put("login", "another") },
                    )
                    store.refresh()
                }
                "repository" -> {
                    val page = script.example("issues")
                    script.enqueue(
                        "issues",
                        page.patch {
                            put(
                                "repository",
                                page["repository"]!!.jsonObject.patch { put("owner", "other") },
                            )
                        },
                    )
                    store.refresh()
                }
                else -> {
                    script.enqueue("account", script.example("account", 1))
                    store.refresh()
                }
            }
            flush()
            assertTrue(change, calls("addComment").isEmpty())
            assertTrue(store.work.pending.value.isEmpty())
        }
    }

    @Test
    fun cancellationConflictReloadsTheNewAttemptWithoutCancellingIt() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.RUNS, "1001")
            store.foreground { true }
            store.begin(ForgeOperation.CANCEL, view)
            val question = view.question!!
            val run = script.example("run")
            script.enqueue("run", run.patch { put("run", getRun(run).patch { put("attempt", 3) }) })
            fake.failNext("forge.cancelRun", "forge_conflict", "The run attempt changed.")
            store.confirm(question)
            flush()
            assertEquals(JsonPrimitive(2), calls("cancelRun").single()["expectedAttempt"])
            assertTrue(view.notice!!.contains("forge_conflict"))
            assertEquals(3L, view.selection.run!!.summary.attempt)
            assertNull(view.question)
        }
    }

    @Test
    fun confirmationsRetireAndRunIdsAreOpaque() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.RUNS, "1001")
            store.foreground { true }
            store.begin(ForgeOperation.CANCEL, view)
            val old = view.question!!
            val run = script.example("run")
            script.enqueue("run", run.patch { put("run", getRun(run).patch { put("attempt", 3) }) })
            store.refresh()
            flush()
            store.confirm(old)
            assertNull(view.question)
            assertEquals(3L, view.selection.run!!.summary.attempt)
            store.begin(ForgeOperation.CANCEL, view)
            val locked = view.question!!
            store.foreground(null)
            store.confirm(locked)
            flush()
            assertTrue(calls("cancelRun").isEmpty())
            store.foreground { true }
            store.begin(ForgeOperation.CANCEL, view)
            store.confirm(view.question!!)
            flush()
            assertEquals(JsonPrimitive("1001"), calls("cancelRun").single()["run"])
            assertEquals(JsonPrimitive(3), calls("cancelRun").single()["expectedAttempt"])
            assertEquals("cancelled", view.selection.run!!.summary.result)
        }
        for (failed in listOf(false, true)) with(Fixture(this)) {
            val run = script.example("run")
            val before = run.patch {
                put(
                    "run",
                    getRun(run).patch {
                        put("canRerun", true)
                        put("result", "failed")
                    },
                )
            }
            script.enqueue("run", before, before)
            open(ForgeTab.RUNS, "1001")
            store.foreground { true }
            val shown = view
            repeat(2) {
                store.begin(if (failed) ForgeOperation.FAILED else ForgeOperation.ALL, shown)
                flush()
            }
            assertEquals(JsonPrimitive(failed), calls("rerunRun").single()["failedOnly"])
            assertEquals("failed", view.selection.run!!.summary.result)
            assertTrue(view.notice!!.contains("accepted"))
        }
    }

    @Test
    fun conflictNeedsExplicitComparisonAndFailedRefreshKeepsDraft() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.EDIT) { copy(title = "changed") }
            val old = draft.original!!.updatedAt
            fake.failNext("forge.editIssue", "forge_conflict", "Changed elsewhere")
            fake.failNext("forge.issue", "not_found", "missing")
            store.submit(draft)
            flush()
            assertFalse(store.ready())
            assertEquals(2, calls("account").size)
            assertTrue(view.notice!!.contains("Changed elsewhere"))
            assertTrue(view.form!!.conflict)
            val issue = script.example("issue")
            script.enqueue(
                "issue",
                issue.patch {
                    put("issue", issue["issue"]!!.jsonObject.patch { put("updatedAt", old + 100) })
                },
            )
            store.refresh()
            flush()
            val current = view.form!!
            store.submit(current)
            flush()
            assertEquals(1, calls("editIssue").size)
            assertEquals(old, current.original!!.updatedAt)
            store.update(current, current.compare(view.detail!!))
            store.submit(view.form!!)
            flush()
            assertEquals(JsonPrimitive(old + 100), calls("editIssue").last()["expectedUpdatedAt"])
            assertEquals(2, calls("editIssue").size)
        }
    }

    @Test
    fun preserveWarningsFailureAdviceCooldownAndPartialClose() = runTest {
        with(Fixture(this)) {
            open()
            script.enqueue("createIssue", script.example("createIssue", 1))
            fake.failNext("forge.issue", "not_found", "not visible")
            store.submit(form(ForgeOperation.CREATE) { copy(title = "Once") })
            flush()
            assertTrue(view.notice!!.contains("GitHub did not apply"))
            assertTrue(view.notice!!.contains("GitHub refused"))
            assertNotNull(view.errors[Part.DETAIL])
            store.refresh()
            flush()
            val draft = form(ForgeOperation.CLOSE) { copy(body = "hello") }
            val message = "Commented. " + "🐳".repeat(3950) + " Advice."
            fake.failNext("forge.setIssueState", "forge_no_permission", message)
            store.submit(draft)
            store.confirm(view.question!!)
            flush()
            assertTrue(view.notice!!.endsWith(message))
            assertEquals("", view.form!!.body)
            fake.failNext("forge.setIssueState", "forge_rate_limited", "Wait")
            store.submit(view.form!!)
            store.confirm(view.question!!)
            flush()
            assertFalse("comment" in calls("setIssueState").last())
            assertFalse(store.ready())
            testScheduler.advanceTimeBy(59999)
            assertFalse(store.ready())
            testScheduler.advanceTimeBy(1)
            flush()
            assertTrue(store.ready())
            assertEquals(2, calls("setIssueState").size)
        }
    }

    @Test
    fun reopenedIssueDraftCannotBeSentAgainAfterTimeout() = runTest {
        for (change in listOf("none", "search", "labels", "space", "numbers", "undo")) with(
            Fixture(this)
        ) {
            open()
            val reply = fake.hold("forge.createIssue")
            val draft =
                form(ForgeOperation.CREATE) {
                    copy(
                        title = "Once",
                        related = if (change == "numbers") "12" else "",
                        milestone = if (change == "numbers") "7" else "",
                        searches = mapOf("issue" to "parent", ForgeOperation.LABELS.name to "bug"),
                    )
                }
            store.submit(draft)
            flush()
            when (change) {
                "space" -> store.update(draft, draft.copy(title = "Once "))
                "numbers" -> store.update(draft, draft.copy(related = "012", milestone = "07"))
                "undo" -> store.update(draft, draft.copy(body = "New body"))
                "search" ->
                    store.update(draft, draft.copy(searches = draft.searches + ("issue" to "")))
                "labels" ->
                    store.update(
                        draft,
                        draft.copy(
                            replacementChosen = true,
                            searches = draft.searches - ForgeOperation.LABELS.name,
                        ),
                    )
            }
            testScheduler.advanceTimeBy(45_000)
            flush()
            if (change == "undo") {
                val edited = checkNotNull(view.form)
                assertFalse(edited.sent)
                store.update(edited, edited.copy(body = ""))
            }
            store.cancelForm()
            store.refresh()
            testScheduler.advanceTimeBy(500)
            flush()
            store.begin(ForgeOperation.CREATE, view)
            flush()
            val restored = checkNotNull(view.form)
            assertEquals("", restored.body)
            assertEquals(if (change == "space") "Once " else "Once", restored.title)
            store.submit(restored)
            flush()
            reply.complete(Unit)
            flush()
            assertEquals(change, 1, calls("createIssue").size)
            assertTrue(restored.problem(view).orEmpty().contains("may have happened"))
        }
    }

    @Test
    fun timeoutAndMalformedResultsDoNotReplay() = runTest {
        for (mode in
            listOf("timeout", "malformed", "lost", "unknown_method", "forge_no_permission")) with(
            Fixture(this)
        ) {
            open(item = "41")
            val draft = form(ForgeOperation.COMMENT) { copy(body = "message") }
            val hold =
                when (mode) {
                    "timeout",
                    "lost" -> fake.hold("forge.addComment")
                    "malformed" -> {
                        script.enqueue("addComment", buildJsonObject {})
                        null
                    }
                    else -> {
                        fake.failNext("forge.addComment", mode, "Check\u0001" + "🐳".repeat(4000))
                        null
                    }
                }
            store.submit(draft)
            flush()
            if (mode == "lost") fake.drop()
            if (mode == "timeout") {
                testScheduler.advanceTimeBy(44999)
                assertTrue(store.work.pending.value.isNotEmpty())
                testScheduler.advanceTimeBy(1)
            }
            flush()
            assertEquals("message", view.form!!.body)
            if (hold != null || mode == "malformed")
                assertTrue(
                    "$mode ${view.notice}",
                    view.notice?.contains("may have happened") == true,
                )
            else {
                assertTrue(view.notice!!.contains("Check?"))
                assertTrue(view.notice!!.contains("…"))
                assertEquals(mode == "unknown_method", view.tooOld)
            }
            hold?.complete(Unit)
            if (fake.state.value !is Connected) fake.connect()
            store.refresh()
            flush()
            assertEquals(1, calls("addComment").size)
        }
    }

    @Test
    fun draftsAreBoundedAcrossMachinesAndRetiredOnReuse() = runTest {
        val work = ForgeWork()
        val fixtures = List(2) { Fixture(this) }
        for (fixture in fixtures) with(fixture) {
            fake.connect()
            flush()
            store =
                ForgeStore(fake, actions, time.backgroundScope, id, ForgeTab.ISSUES, work = work)
            flush()
            for (i in 1..16) {
                store.open("$i")
                flush()
                form(ForgeOperation.COMMENT) { copy(body = "message $i") }
                store.cancelForm()
            }
        }
        with(fixtures.last()) {
            store.begin(ForgeOperation.EDIT, view)
            assertTrue(view.full)
            assertEquals(32, work.drafts.value.size)
            store.cancelForm()
            val resumed = form(ForgeOperation.COMMENT)
            assertEquals("message 16", resumed.body)
            store.cancelForm(true)
            form(ForgeOperation.EDIT)
            assertEquals(32, work.drafts.value.size)
            fake.removeProject(id)
            flush()
            fake.change(FakeMachine.project(id))
            flush()
            assertTrue(view.retired)
            assertEquals(16, work.drafts.value.size)
        }
    }

    @Test
    fun repeatedImmediateRerunNeedsAnotherGesture() = runTest {
        with(Fixture(this)) {
            val page = script.example("run")
            val accepted = page.patch { put("run", getRun(page).patch { put("canRerun", true) }) }
            script.enqueue("run", accepted, accepted, accepted)
            open(ForgeTab.RUNS, "1001")
            store.foreground { true }
            assertFalse(view.offers(ForgeOperation.FAILED))
            store.begin(ForgeOperation.ALL, view)
            flush()
            testScheduler.advanceTimeBy(399)
            store.begin(ForgeOperation.ALL, view)
            flush()
            assertEquals(1, calls("rerunRun").size)
            testScheduler.advanceTimeBy(1)
            flush()
            store.begin(ForgeOperation.ALL, view)
            flush()
            assertEquals(2, calls("rerunRun").size)
        }
    }

    @Test
    fun reconnectAndSignOutRequireFreshChecksAndNeverRetargetTheForm() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.CLOSE) { copy(body = "keep") }
            store.submit(draft)
            val old = view.question!!
            fake.drop()
            flush()
            fake.connect()
            flush()
            assertNull(view.question)
            store.confirm(old)
            store.submit(draft)
            assertNull(view.question)
            val held = fake.hold("forge.issue")
            store.refresh()
            flush()
            assertFalse(store.ready())
            held.complete(Unit)
            flush()
            assertEquals(draft, view.form)
            store.submit(draft)
            val question = view.question!!
            script.enqueue("account", script.example("account", 1))
            store.refresh()
            flush()
            assertNull(view.question)
            assertNull(view.form)
            assertNull(view.login)
            store.confirm(question)
            script.enqueue("account", script.example("account").patch { put("login", "someone") })
            store.refresh()
            flush()
            store.open("41")
            flush()
            assertEquals("", form(ForgeOperation.CLOSE).body)
            assertEquals("keep", store.work.drafts.value[draft.key]!!.body)
            assertTrue(calls("setIssueState").isEmpty())
        }
    }

    @Test
    fun pendingIssueSearchAndOldSelectionCannotChangeTheDestination() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft =
                form(ForgeOperation.ADD) { copy(searches = mapOf("issue" to "q".repeat(256))) }
            val held = fake.hold("forge.issues")
            store.related(draft)
            flush()
            store.update(draft, draft.copy(searches = mapOf("issue" to "other")))
            held.complete(Unit)
            flush()
            assertNull(view.related)
            val page = script.example("issues")
            script.enqueue(
                "issues",
                page.patch {
                    put(
                        "repository",
                        page["repository"]!!.jsonObject.patch { put("name", "another") },
                    )
                },
            )
            store.related(view.form!!)
            flush()
            assertNull(view.related)
            assertNotNull(view.errors[Part.RELATED])
            assertEquals("widget", view.form!!.place.destination.repository.name)
            assertTrue(calls("addSubIssue").isEmpty())
        }
    }

    @Test
    fun editsKeepRawBodiesAndNeverWriteThroughTheReadWorker() = runTest {
        with(Fixture(this)) {
            script.enqueue("issue", script.example("issue"))
            open(item = "41")
            val edit = form(ForgeOperation.EDIT) { copy(body = "") }
            assertFalse("title" in edit.request().params)
            val result = runCatching {
                actions.forge(fake.state.value as Connected, edit.request()) { true }
            }
            assertTrue(result.exceptionOrNull() is IllegalArgumentException)
            assertTrue(calls("editIssue").isEmpty())
            store.submit(edit)
            flush()
            assertEquals("", view.detail!!.body)
        }
    }

    @Test
    fun immediateRefusalDoesNotRepeatComment() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.COMMENT) { copy(body = "Once") }
            fake.failNext("forge.addComment", "forge_no_permission", "Denied")
            repeat(2) {
                store.submit(draft)
                flush()
            }
            assertEquals(1, calls("addComment").size)
            testScheduler.advanceTimeBy(400)
            flush()
            store.submit(draft)
            flush()
            assertEquals(2, calls("addComment").size)
        }
    }

    @Test
    fun changedSearchRepositoryBlocksChildSubmission() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.ADD) { copy(related = "42") }
            val page = script.example("issues")
            script.enqueue(
                "issues",
                page.patch {
                    put(
                        "repository",
                        page.getValue("repository").jsonObject.patch { put("name", "other") },
                    )
                },
            )
            store.related(draft)
            flush()
            store.submit(draft)
            flush()
            assertTrue(calls("addSubIssue").isEmpty())
            assertFalse(store.ready())
        }
    }

    @Test
    fun cancelledLabelsCannotReplaceLabelsAddedElsewhere() = runTest {
        for (refresh in listOf(false, true)) with(Fixture(this)) {
            open(item = "41")
            val saved = form(ForgeOperation.LABELS) { copy(labels = labels + "urgent") }
            store.cancelForm()
            val page = script.example("issue")
            val issue = page.getValue("issue").jsonObject
            val labels = issue.getValue("labels").jsonArray
            val backend = labels.first().jsonObject.patch { put("name", "backend") }
            val changed = page.patch {
                put("issue", issue.patch { put("labels", JsonArray(labels + backend)) })
            }
            script.enqueue("issue", changed, changed)
            if (refresh) {
                store.refresh()
                flush()
            }
            val reopened = form(ForgeOperation.LABELS)
            assertEquals(saved.labels, reopened.labels)
            store.submit(reopened)
            flush()
            assertTrue(calls("setLabels").isEmpty())
            assertEquals(JsonPrimitive(true), calls("issue").last()["refresh"])
            assertTrue(view.detail!!.labels.any { it.name == "backend" })
            store.cancelForm(discard = true)
            val fresh = form(ForgeOperation.LABELS)
            assertTrue("backend" in fresh.labels)
            val version = view.detail!!.updatedAt
            store.submit(fresh)
            flush()
            assertEquals(JsonPrimitive(version), calls("setLabels").single()["expectedUpdatedAt"])
        }
    }

    @Test
    fun milestoneDraftChecksOnlyTheMilestoneBeforeSendingTheLatestVersion() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.MILESTONE) { copy(milestone = "7") }
            val issue = view.detail!!
            assertNotNull(draft.problem(issue.copy(milestone = null)))
            val page = script.example("issue")
            val latest =
                page.getValue("issue").jsonObject.patch {
                    put("updatedAt", issue.updatedAt + 1)
                }
            script.enqueue("issue", page.patch { put("issue", latest) })
            store.submit(draft)
            flush()
            assertEquals(
                JsonPrimitive(issue.updatedAt + 1),
                calls("setMilestone").single()["expectedUpdatedAt"],
            )
        }
    }

    @Test
    fun refreshedIncompleteSetsNeedExplicitReplacement() = runTest {
        for (action in listOf(ForgeOperation.LABELS, ForgeOperation.ASSIGNEES)) with(
            Fixture(this)
        ) {
            open(item = "41")
            val draft = form(action)
            flush()
            assertNull(draft.problem(view.detail))
            val page = script.example("issue")
            script.enqueue(
                "issue",
                page.patch {
                    put(
                        "issue",
                        page.getValue("issue").jsonObject.patch {
                            put("labelsMore", true)
                            put("assigneesMore", true)
                        },
                    )
                },
            )
            store.refresh()
            flush()
            assertNotNull(view.form!!.problem(view.detail))
            store.submit(view.form!!)
            flush()
            assertTrue(fake.calls.none { it.method.startsWith("forge.set") })
            store.cancelForm(discard = true)
            val replacement = form(action) { copy(complete = true, replacementChosen = true) }
            val partial = view.detail!!
            assertNull(replacement.problem(partial))
            assertNotNull(replacement.problem(partial.copy(updatedAt = partial.updatedAt + 1)))
        }
    }

    @Test
    fun renamePreservesDraftButPathChangeRetiresIt() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val work = store.work
            val draft = form(ForgeOperation.COMMENT) { copy(body = "Remember") }
            fake.change(FakeMachine.project(id, "Renamed"))
            flush()
            work.retire(fake)
            assertSame(draft, work.drafts.value[draft.key])
            store = ForgeStore(fake, actions, time.backgroundScope, id, ForgeTab.ISSUES, "41", work)
            flush()
            assertEquals("Remember", form(ForgeOperation.COMMENT).body)
            fake.change(FakeMachine.project(id, "Renamed", "/elsewhere"))
            flush()
            work.retire(fake)
            assertTrue(work.drafts.value.isEmpty())
        }
    }

    @Test
    fun heldCreationReportsBothWarningsWithoutNavigating() = runTest {
        for (edit in listOf(false, true)) with(Fixture(this)) {
            open()
            val gate = fake.hold("forge.createIssue")
            script.enqueue("createIssue", script.example("createIssue", 1))
            val draft = form(ForgeOperation.CREATE) { copy(title = "First") }
            store.submit(draft)
            flush()
            if (edit) store.update(draft, draft.copy(title = "Next")) else store.refresh()
            flush()
            gate.complete(Unit)
            flush()
            assertTrue(view.notice.orEmpty().contains("GitHub did not apply"))
            assertTrue(view.notice.orEmpty().contains("GitHub refused"))
            assertNull(view.item)
            if (edit) assertEquals("Next", view.form!!.title)
        }
    }

    @Test
    fun heldPartialCloseExplainsPostedComment() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val gate = fake.hold("forge.setIssueState")
            fake.failNext("forge.setIssueState", "forge_no_permission", "Commented. Denied")
            val draft = form(ForgeOperation.CLOSE) { copy(body = "First") }
            store.submit(draft)
            store.confirm(view.question!!)
            flush()
            store.update(draft, draft.copy(body = "Next"))
            gate.complete(Unit)
            flush()
            assertTrue(view.notice.orEmpty().contains("Commented. Denied"))
            assertEquals("Next", view.form!!.body)
        }
    }

    @Test
    fun conflictReasonSurvivesAccountChange() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.EDIT) { copy(title = "Edit") }
            fake.failNext("forge.editIssue", "forge_conflict", "Changed elsewhere")
            script.enqueue("account", script.example("account").patch { put("login", "another") })
            store.submit(draft)
            flush()
            assertEquals("another", view.login)
            assertTrue(view.notice.orEmpty().contains("Changed elsewhere"))
        }
    }

    @Test
    fun reopeningBeforeWriteFinishesRejectsEarlierList() = runTest {
        with(Fixture(this)) {
            open()
            val gate = fake.hold("forge.createIssue")
            store.submit(form(ForgeOperation.CREATE) { copy(title = "Once") })
            flush()
            val work = store.work
            store.close()
            val list = fake.hold("forge.issues")
            store =
                ForgeStore(fake, actions, time.backgroundScope, id, ForgeTab.ISSUES, work = work)
            flush()
            assertNull(view.repository)
            gate.complete(Unit)
            flush()
            list.complete(Unit)
            flush()
            assertNull(view.list.page)
            assertFalse(store.ready())
            store.refresh()
            flush()
            assertTrue(store.ready())
        }
    }

    @Test
    fun confirmedCreationErrorRetiresSubmittedDraft() = runTest {
        with(Fixture(this)) {
            open()
            fake.failNext(
                "forge.createIssue",
                "forge_unavailable",
                "Created issue #123. Load it again.",
            )
            val draft = form(ForgeOperation.CREATE) { copy(title = "Once") }
            store.submit(draft)
            flush()
            assertNull(view.form)
            assertTrue(store.work.drafts.value.isEmpty())
            assertTrue(view.notice.orEmpty().contains("Created issue #123"))
            assertEquals("123", view.item)
        }
    }

    @Test
    fun serverUncertaintyBlocksRetryUntilRefresh() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            fake.failNext(
                "forge.addComment",
                "forge_unavailable",
                "The change may have happened. Load the item again. Check first.",
            )
            val draft = form(ForgeOperation.COMMENT) { copy(body = "Once") }
            store.submit(draft)
            flush()
            assertFalse(store.ready())
            testScheduler.advanceTimeBy(500)
            store.submit(draft)
            flush()
            assertEquals(1, calls("addComment").size)
            assertTrue(view.notice.orEmpty().contains("Check first"))
            assertTrue(view.form!!.sent)
        }
    }

    @Test
    fun fakePreservesSingleFooter() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val text = "Hello\n\n<sub>Sent from Whaleshark</sub>"
            store.submit(form(ForgeOperation.COMMENT) { copy(body = text) })
            flush()
            assertEquals(text, view.commentPage!!.items.first().body)
        }
    }

    @Test
    fun pendingIdentityAndDraftEpochAreIndependent() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val place = store.place()!!
            assertTrue(
                place.conflicts(
                    place.copy(
                        destination = place.destination.copy(project = "other", login = "another")
                    )
                )
            )
            val other = Fixture(time)
            val different =
                listOf(
                    place.copy(machine = other.fake),
                    place.copy(epoch = "other"),
                    place.copy(
                        destination =
                            place.destination.copy(
                                repository = place.destination.repository.copy(name = "other")
                            )
                    ),
                    place.copy(tab = ForgeTab.RUNS),
                    place.copy(item = "42"),
                )
            for (next in different) assertFalse(place.conflicts(next))
            assertFalse(place.copy(epoch = "other").current())
            assertTrue(place.current())
        }
    }

    @Test
    fun draftEditsAndDiscardsRequireCurrentRevision() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val old = form(ForgeOperation.COMMENT) { copy(body = "one") }
            store.update(old, old.copy(body = "two"))
            val current = view.form!!
            store.update(old, old.copy(body = "stale"))
            store.update(
                current,
                current.copy(key = current.key.copy(action = ForgeOperation.CLOSE)),
            )
            store.work.discard(old)
            assertSame(current, view.form)
            assertSame(current, store.work.drafts.value[old.key])
            store.work.discard(current)
            store.update(current, current.copy(body = "revived"))
            assertTrue(store.work.drafts.value.isEmpty())
        }
    }

    @Test
    fun trimCutBodyAndReplacementLimitsBlockInvalidDrafts() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val issue = view.detail!!
            val draft = form(ForgeOperation.EDIT)
            assertNotNull(draft.copy(title = "  " + issue.title + " ").problem(issue))
            assertTrue(issue.cut)
            assertNotNull(draft.copy(title = "Change", body = "hidden").problem(issue))
            val create = ForgeForm(draft.key.copy(action = ForgeOperation.CREATE), title = "Valid")
            assertNull(create.copy(body = "🐳".repeat(65536)).problem(null))
            assertNotNull(create.copy(body = "🐳".repeat(65537)).problem(null))
            assertNotNull(create.copy(body = "bad\u0000").problem(null))
            assertNotNull(create.copy(labels = List(51) { "l$it" }).problem(null))
            assertNotNull(create.copy(assignees = List(11) { "a$it" }).problem(null))
            assertNull(
                create
                    .copy(labels = List(50) { "l$it" }, assignees = List(10) { "a$it" })
                    .problem(null)
            )
        }
    }

    @Test
    fun backRebindingAndOldConfirmationsCannotSend() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.CLOSE) { copy(body = "Exactly once") }
            store.submit(draft)
            val first = view.question!!
            assertTrue(store.back())
            assertNull(view.question)
            assertSame(draft, view.form)
            store.submit(draft)
            val second = view.question!!
            store.confirm(first)
            assertSame(second, view.question)
            store.foreground { true }
            assertNull(view.question)
            store.confirm(second)
            flush()
            assertTrue(calls("setIssueState").isEmpty())
            store.submit(draft)
            store.confirm(view.question!!)
            flush()
            assertEquals(JsonPrimitive("Exactly once"), calls("setIssueState").single()["comment"])
        }
    }

    @Test
    fun displayedVersionAndWorkerTermsAreCheckedSeparately() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.CLOSE)
            val shown = view
            store.submit(draft, shown.copy())
            assertNull(view.question)
            store.submit(draft)
            val q = view.question!!
            assertTrue(store.eligible(q))
            val otherConnection =
                Submission(
                    q.form,
                    q.connection.copy(),
                    q.version,
                    q.issue,
                    q.run,
                    q.foreground,
                    q.visit,
                )
            assertFalse(store.eligible(otherConnection))
            val otherBinding =
                Submission(q.form, q.connection, q.version, q.issue, q.run, { true }, q.visit)
            assertFalse(store.eligible(otherBinding))
            assertFalse(store.eligible(q, view.copy(stale = true)))
            assertFalse(store.eligible(q, view.copy(version = view.version + 1)))
            assertFalse(store.eligible(q, view.copy(visit = view.visit + 1)))
            assertFalse(store.eligible(q, view.copy(item = "42")))
            assertFalse(store.eligible(q, view.copy(login = "other")))
            assertFalse(
                store.eligible(q, view.copy(repository = view.repository!!.copy(name = "other")))
            )
            assertFalse(store.eligible(q, view.copy(detail = view.detail!!.copy(updatedAt = 900))))
            assertFalse(store.eligible(q, view.copy(form = draft.copy())))
            assertFalse(store.ready(view.copy(stale = true)))
            assertFalse(store.ready(view.copy(login = null)))
            assertFalse(store.ready(view.copy(login = "bad\n")))
            assertFalse(store.ready(view.copy(busy = setOf(Part.DETAIL))))
            store.work.discard(draft)
            assertFalse(store.eligible(q))
        }
        with(Fixture(this)) {
            open(ForgeTab.RUNS, "1001")
            store.foreground { true }
            store.begin(ForgeOperation.CANCEL, view)
            val q = view.question!!
            val run = view.selection.run!!
            val changed = run.copy(summary = run.summary.copy(attempt = run.summary.attempt + 1))
            assertFalse(
                store.eligible(q, view.copy(selection = view.selection.copy(run = changed)))
            )
            val denied =
                view.copy(selection = view.selection.copy(run = run.copy(canCancel = false)))
            assertFalse(denied.offers(ForgeOperation.CANCEL))
            store.confirm(q)
            flush()
            assertEquals("Cancellation request accepted.", view.notice)
            assertEquals(JsonPrimitive(run.summary.id), calls("cancelRun").single()["run"])
        }
    }

    @Test
    fun permissionLossBlocksAnOtherwiseCurrentEdit() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.EDIT) { copy(title = "Title") }
            val page = script.example("issue")
            val issue = page.getValue("issue").jsonObject
            script.enqueue(
                "issue",
                page.patch {
                    put(
                        "issue",
                        issue.patch {
                            put(
                                "viewer",
                                issue.getValue("viewer").jsonObject.patch { put("canEdit", false) },
                            )
                        },
                    )
                },
            )
            store.refresh()
            flush()
            store.update(draft, draft.compare(view.detail!!))
            assertNull(view.form!!.problem(view.detail))
            store.submit(view.form!!)
            flush()
            assertTrue(calls("editIssue").isEmpty())
        }
    }

    @Test
    fun lateCreationCannotNavigateAfterReturnOrReconnect() = runTest {
        for (change in listOf("return", "connection", "account", "differentRepository")) with(
            Fixture(this)
        ) {
            open()
            val gate = fake.hold("forge.createIssue")
            store.submit(form(ForgeOperation.CREATE) { copy(title = "old") })
            flush()
            when (change) {
                "return" -> {
                    store.cancelForm()
                    store.select(ForgeTab.RUNS)
                    store.select(ForgeTab.ISSUES)
                }
                "connection" -> {
                    fake.drop()
                    fake.connect()
                    flush()
                    store.refresh()
                }
                "account" -> {
                    script.enqueue(
                        "account",
                        script.example("account").patch { put("login", "other") },
                    )
                    store.refresh()
                }
                else -> {
                    val page = script.example("issues")
                    script.enqueue(
                        "issues",
                        page.patch {
                            put(
                                "repository",
                                page.getValue("repository").jsonObject.patch {
                                    put("name", "other")
                                },
                            )
                        },
                    )
                    store.refresh()
                }
            }
            flush()
            gate.complete(Unit)
            flush()
            assertNull(view.item)
            if (change != "connection") assertNull(view.notice)
            assertEquals(change, change in setOf("return", "account"), view.stale)
        }
    }

    @Test
    fun commentPageRetiresVisibleQuestion() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.CLOSE)
            store.submit(draft)
            val q = view.question!!
            store.comments()
            flush()
            assertNull(view.question)
            store.confirm(q)
            flush()
            assertTrue(calls("setIssueState").isEmpty())
        }
    }

    @Test
    fun unknownRepositoryKeepsUnrelatedPendingList() = runTest {
        with(Fixture(this)) {
            open()
            val gate = fake.hold("forge.createIssue")
            store.submit(form(ForgeOperation.CREATE) { copy(title = "Once") })
            flush()
            val work = store.work
            store.close()
            val page = script.example("issues")
            script.enqueue(
                "issues",
                page.patch {
                    put(
                        "repository",
                        page.getValue("repository").jsonObject.patch { put("name", "elsewhere") },
                    )
                },
            )
            val list = fake.hold("forge.issues")
            store =
                ForgeStore(fake, actions, time.backgroundScope, id, ForgeTab.ISSUES, work = work)
            flush()
            gate.complete(Unit)
            flush()
            list.complete(Unit)
            flush()
            assertEquals("elsewhere", view.repository!!.name)
            assertTrue(store.ready())
        }
    }

    @Test
    fun repeatedRefusalsCoverDraftsAndConfirmations() = runTest {
        for (action in ForgeOperation.entries) with(Fixture(this)) {
            val pullMethod =
                when (action) {
                    ForgeOperation.ASK,
                    ForgeOperation.AGAIN,
                    ForgeOperation.WITHDRAW -> "requestReviews"
                    ForgeOperation.REVERT -> "revertPullRequest"
                    ForgeOperation.REVIEW -> "review"
                    ForgeOperation.LINE -> "lineComment"
                    ForgeOperation.REPLY -> "reply"
                    ForgeOperation.RESOLVE,
                    ForgeOperation.UNRESOLVE -> "resolveThread"
                    ForgeOperation.DRAFT,
                    ForgeOperation.READY -> "setDraft"
                    ForgeOperation.MERGE -> "merge"
                    ForgeOperation.UPDATE -> "updateBranch"
                    ForgeOperation.ENABLE,
                    ForgeOperation.DISABLE -> "setAutoMerge"
                    else -> null
                }
            if (pullMethod != null) {
                if (pullMethod == "requestReviews") fake.features += "review-requests"
                if (action == ForgeOperation.REVERT) {
                    fake.features += GITHUB_REVERT
                    merged()
                } else if (action == ForgeOperation.MERGE)
                    script.enqueue("pullRequest", script.mergeablePull())
                else
                    pull {
                        if (pullMethod == "requestReviews") {
                            putJsonObject("viewer") {
                                put("canEdit", true)
                                put("canMerge", true)
                                put("canReview", false)
                                put("canRequestReviews", true)
                            }
                        }
                        if (action != ForgeOperation.READY) put("state", "open")
                        put("mergeable", "behind")
                        put("autoMerge", action == ForgeOperation.DISABLE)
                        if (action == ForgeOperation.UNRESOLVE) {
                            val thread =
                                script
                                    .example("pullRequest")
                                    .getValue("pullRequest")
                                    .jsonObject
                                    .getValue("threads")
                                    .jsonArray
                                    .single()
                                    .jsonObject
                            putJsonArray("threads") { add(thread.patch { put("resolved", true) }) }
                        }
                    }
                open(ForgeTab.PULLS, "42")
                store.foreground { true }
                if (action == ForgeOperation.LINE) {
                    patchLines()
                    store.choose(view, "old", 5)
                }
                val thread =
                    if (pullMethod in listOf("reply", "resolveThread")) "thread-2" else null
                repeat(2) {
                    fake.failNext("forge.$pullMethod", "forge_no_permission", "Denied")
                    if (view.form == null) {
                        val reviewer = if (action == ForgeOperation.WITHDRAW) "brook" else "sky"
                        store.begin(action, view, thread = thread, reviewer = reviewer)
                        view.form?.let {
                            val draft =
                                if (action == ForgeOperation.ASK)
                                    it.copy(reviewers = listOf(reviewer))
                                else it.copy(body = "Once", method = "merge")
                            store.update(it, draft)
                        }
                    }
                    view.form?.let { store.submit(it) }
                    if (action == ForgeOperation.MERGE) flush()
                    view.question?.let(store::confirm)
                    flush()
                }
                assertEquals(action.name, 1, calls(pullMethod).size)
                return@with
            }
            if (
                action in
                    listOf(
                        ForgeOperation.APPROVE_RUN,
                        ForgeOperation.CANCEL,
                        ForgeOperation.ALL,
                        ForgeOperation.FAILED,
                    )
            ) {
                val run = script.example("run")
                if (action != ForgeOperation.CANCEL)
                    script.enqueue(
                        "run",
                        run.patch {
                            put(
                                "run",
                                getRun(run).patch {
                                    if (action == ForgeOperation.APPROVE_RUN) {
                                        put("result", "needs-action")
                                        putJsonObject("approval") {
                                            put("login", "bay")
                                            put("fork", "bay/widget")
                                            put("number", 42)
                                            putJsonArray("files") {}
                                        }
                                    } else {
                                        put("canRerun", true)
                                        put("result", "failed")
                                    }
                                },
                            )
                        },
                    )
                open(ForgeTab.RUNS, "1001")
            } else {
                val page = script.example("issue")
                if (action == ForgeOperation.REOPEN)
                    script.enqueue(
                        "issue",
                        page.patch {
                            put(
                                "issue",
                                page.getValue("issue").jsonObject.patch { put("state", "closed") },
                            )
                        },
                    )
                open(item = if (action == ForgeOperation.CREATE) null else "41")
            }
            store.foreground { true }
            val child =
                if (action == ForgeOperation.REMOVE) view.detail!!.subIssueItems.first().number
                else null
            val draft =
                if (action.draft)
                    form(action) {
                        when (action) {
                            ForgeOperation.EDIT,
                            ForgeOperation.CREATE -> copy(title = "New")
                            ForgeOperation.COMMENT -> copy(body = "Once")
                            ForgeOperation.ADD -> copy(related = "42")
                            else -> this
                        }
                    }
                else
                    ForgeForm(
                        FormKey(store.place()!!, action),
                        commit = view.selection.run?.summary?.headCommit,
                        related = child?.toString().orEmpty(),
                    )
            flush()
            val method =
                if (action == ForgeOperation.CANCEL) "forge.cancelRun"
                else draft.request().method.name
            repeat(2) {
                fake.failNext(method, "forge_no_permission", "Denied")
                if (action.draft) store.submit(draft) else store.begin(action, view, child)
                if (action.question) store.confirm(view.question!!)
                flush()
            }
            assertEquals(action.name, 1, fake.calls.count { it.method == method })
        }
    }

    @Test
    fun acceptedChangesAndCommentedUncertaintyKeepSpecificAdvice() = runTest {
        for ((action, advice) in
            listOf(
                ForgeOperation.EDIT to "Edited the issue. Load it again.",
                ForgeOperation.LABELS to "GitHub accepted the request. Load the issue again.",
                ForgeOperation.CLOSE to "Commented. Changed the issue state. Load it again.",
                ForgeOperation.CLOSE to
                    "Commented. The change may have happened. Load the item again.",
            )) with(Fixture(this)) {
            open(item = "41")
            val draft =
                form(action) {
                    when (action) {
                        ForgeOperation.EDIT -> copy(title = "Revised")
                        ForgeOperation.CLOSE -> copy(body = "Posted")
                        else -> this
                    }
                }
            flush()
            fake.failNext(draft.request().method.name, "forge_failed", advice)
            store.submit(draft)
            if (action.question) store.confirm(view.question!!)
            flush()
            assertEquals("forge_failed · $advice", view.notice)
            if ("may have" in advice) {
                assertTrue(view.form!!.sent)
                assertEquals("", view.form!!.body)
                assertFalse(store.ready())
                assertEquals(1, calls("issue").size)
            } else {
                assertNull(view.form)
                assertTrue(store.work.drafts.value.isEmpty())
                assertEquals(if (action == ForgeOperation.LABELS) 3 else 2, calls("issue").size)
            }
        }
    }

    @Test
    fun disconnectedAndReplacedConnectionsBlockBeforeCollection() = runTest {
        with(Fixture(this)) {
            open(item = "41")
            val draft = form(ForgeOperation.COMMENT) { copy(body = "One") }
            val shown = view
            fake.drop()
            assertFalse(store.ready(shown))
            fake.connect()
            assertFalse(store.ready(shown))
            store.submit(draft)
            flush()
            assertTrue(calls("addComment").isEmpty())
        }
    }

    @Test
    fun pullStartUsesTheMatchingRemoteOrKeepsTheDraft() = runTest {
        with(Fixture(this)) {
            fake.features += "forge-start-remote"
            pull { put("fromFork", true) }
            open(ForgeTab.PULLS, "42")
            fake.failNext("forge.startText", "no_remote", "No remote for acme/widget")
            store.prepare { _, _ -> fail() }
            flush()
            assertNotNull(view.errors[Part.START])
            assertNotNull(calls("startText").single()["repository"])
            script.enqueue("startText", script.example("startText").patch { put("remote", "team") })
            var proposed = false
            store.prepare { text, from ->
                assertEquals("team", from.source?.remote)
                assertEquals(view.selection.pull?.summary?.base, from.source?.branch)
                assertTrue(text.contains("refs/pull/42/head"))
                proposed = true
            }
            flush()
            assertTrue(proposed)
        }
    }

    private fun Fixture.pull(block: JsonObjectBuilder.() -> Unit) {
        val example = script.example("pullRequest")
        script.enqueue(
            "pullRequest",
            example.patch {
                put("pullRequest", example.getValue("pullRequest").jsonObject.patch(block))
            },
        )
    }

    private fun Fixture.patchLines() {
        store.section(PullTab.Files)
        flush()
        val result = script.example("fileDiff")
        script.enqueue(
            "fileDiff",
            result.patch {
                put(
                    "diff",
                    result.getValue("diff").jsonObject.patch {
                        put(
                            "hunks",
                            Json.parseToJsonElement(
                                """[{"oldStart":5,"newStart":10,"lines":[{"kind":"removed","text":"x"},{"kind":"context","text":"y"},{"kind":"added","text":"z"}]}]"""
                            ),
                        )
                    },
                )
            },
        )
        store.openFile("lib/a")
        flush()
        assertNotNull(view.selection.diff)
    }

    @Test
    fun lineSelectionRequiresDisplayedCoordinatesAndPostsOnce() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            for ((side, n) in
                listOf(
                    "old" to 7L,
                    "new" to 9L,
                    "left" to 10L,
                    "new" to 0L,
                    "old" to Int.MAX_VALUE + 1L,
                )) {
                store.choose(view, side, n)
                assertNull(view.anchor)
            }
            store.choose(view, "old", 5)
            store.choose(view, "new", 10, true)
            store.choose(view, "old", 5, true)
            assertEquals(Anchor("lib/a", "old", 5), view.anchor)
            store.choose(view, "old", 6, true)
            assertEquals(Anchor("lib/a", "old", 6, 5), view.anchor)
            store.choose(view, "new", 10)
            store.choose(view, "new", 11, true)
            val draft = form(ForgeOperation.LINE) { copy(body = "Review this") }
            val held = fake.hold("forge.lineComment")
            store.submit(draft)
            store.submit(draft)
            flush()
            val sent = calls("lineComment").single()
            assertEquals(JsonPrimitive("lib/a"), sent["path"])
            assertEquals(JsonPrimitive("new"), sent["side"])
            assertEquals(JsonPrimitive(10), sent["startLine"])
            assertEquals(JsonPrimitive(11), sent["line"])
            assertEquals(JsonPrimitive("a".repeat(40)), sent["commit"])
            held.complete(Unit)
            flush()
            assertEquals(2, calls("pullRequest").size)
            assertEquals(
                "Review this\n\n$FORGE_FOOTER",
                view.selection.pull!!.threads.last().comments.single().body,
            )
            assertNull(view.form)
            store.back()
            store.choose(view, "new", 1)
            assertNull(view.anchor)
        }
    }

    @Test
    fun pendingReviewSurvivesDismissalReconnectAndHeadChange() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "new", 10)
            store.pend(form(ForgeOperation.LINE) { copy(body = "Pending") })
            assertTrue(calls("lineComment").isEmpty())
            store.back()
            var left = false
            for (leave in
                listOf<() -> Unit>(
                    { store.back() },
                    { store.select(ForgeTab.RUNS) },
                    { store.open("43") },
                    { store.search("other") },
                    { store.leaving { left = true } },
                )) {
                leave()
                assertTrue(view.leaving)
                store.back()
                assertFalse(left)
                assertEquals("Pending", store.work.pendingReview!!.lines.single().line.body)
            }
            fake.drop()
            flush()
            fake.connect()
            flush()
            pull { put("headCommit", "b".repeat(64)) }
            store.refresh()
            flush()
            assertNull(view.selection.diff)
            val old = form(ForgeOperation.REVIEW) { copy(body = "Overall") }
            assertEquals("a".repeat(40), old.commit)
            store.submit(old)
            flush()
            assertTrue(calls("review").isEmpty())
            store.cancelForm()
            patchLines()
            store.choose(view, "old", 5)
            val next = form(ForgeOperation.REVIEW) { copy(commit = view.inspected) }
            assertNotNull(next.problem(view))
            val revised =
                next.copy(
                    lines = listOf(PendingLine(next.commit!!, ReviewLine(view.anchor!!, "Pending")))
                )
            store.update(next, revised)
            val final = view.form!!
            val gate = fake.hold("forge.review")
            store.submit(final)
            store.submit(final)
            flush()
            assertTrue(calls("lineComment").isEmpty())
            val sent = calls("review").single()
            assertEquals(JsonPrimitive("b".repeat(64)), sent["commit"])
            assertEquals(JsonPrimitive("Overall"), sent["body"])
            val line = sent.getValue("comments").jsonArray.single().jsonObject
            assertEquals(JsonPrimitive(5), line["line"])
            assertEquals(JsonPrimitive("Pending"), line["body"])
            gate.complete(Unit)
            flush()
            assertNull(store.work.pendingReview)
            assertEquals("Overall\n\n$FORGE_FOOTER", script.reviewBody)
        }
    }

    @Test
    fun pendingReviewLimitIsSharedAndUncertainSubmissionCannotReplay() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "new", 11)
            val draft = form(ForgeOperation.REVIEW) { copy(body = "Text") }
            val line = PendingLine(draft.commit!!, ReviewLine(view.anchor!!, "Body"))
            store.update(draft, draft.copy(lines = List(50) { line }))
            val review = view.form!!
            assertEquals(50, review.lines.size)
            assertNull(store.work.save(review.copy(lines = List(51) { line })))
            assertNull(
                store.work.save(
                    review.copy(key = review.key.copy(place = review.place.copy(item = "43")))
                )
            )
            store.cancelForm()
            store.pend(form(ForgeOperation.LINE) { copy(body = "51") })
            assertTrue(view.notice!!.contains("50"))
            store.cancelForm()
            script.enqueue("review", buildJsonObject {})
            store.submit(form(ForgeOperation.REVIEW))
            flush()
            assertTrue(view.stale)
            assertTrue(view.notice!!.contains("may have happened"))
            store.refresh()
            flush()
            store.submit(view.form!!)
            flush()
            assertEquals(1, calls("review").size)
            assertEquals(50, view.form!!.lines.size)
            store.back()
            store.back()
            store.back()
            store.answerLeave(true)
            assertNull(store.work.pendingReview)
            assertNull(view.item)
        }
    }

    @Test
    fun reviewPermissionIsIndependentAndApprovalMayBeEmpty() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val review = form(ForgeOperation.REVIEW) { copy(event = "approve") }
            store.submit(review)
            flush()
            assertTrue(calls("review").isEmpty())
            pull {
                putJsonObject("viewer") {
                    put("canEdit", false)
                    put("canReview", true)
                    put("canMerge", false)
                }
            }
            store.refresh()
            flush()
            assertFalse(view.offers(ForgeOperation.MERGE))
            assertFalse(view.offers(ForgeOperation.EDIT))
            fake.failNext(
                "forge.review",
                "forge_forbidden",
                "Cannot approve your own pull request.",
            )
            store.submit(review)
            flush()
            assertTrue(view.notice!!.contains("own pull request"))
            time.testScheduler.advanceTimeBy(401)
            store.submit(review)
            flush()
            assertEquals(FORGE_FOOTER, script.reviewBody)
            assertEquals(JsonPrimitive(""), calls("review").last()["body"])
        }
    }

    @Test
    fun threadActionsOnlyUseCurrentThreadAndPermissions() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            for (id in listOf("review_1", "missing", "thread-2!")) {
                store.begin(ForgeOperation.REPLY, view, thread = id)
                assertNull(view.form)
            }
            store.begin(ForgeOperation.REPLY, view, thread = "thread-2")
            store.update(view.form!!, view.form!!.copy(body = "Reply"))
            store.submit(view.form!!)
            flush()
            assertEquals(JsonPrimitive("thread-2"), calls("reply").single()["thread"])
            assertEquals(
                "Reply\n\n$FORGE_FOOTER",
                view.selection.pull!!.threads.single().comments.last().body,
            )
            for (action in listOf(ForgeOperation.RESOLVE, ForgeOperation.UNRESOLVE)) {
                time.testScheduler.advanceTimeBy(401)
                store.begin(action, view, thread = "thread-2")
                flush()
                assertEquals(
                    action == ForgeOperation.RESOLVE,
                    view.selection.pull!!.threads.single().resolved,
                )
            }
            val thread = view.selection.pull!!.threads.single()
            assertFalse(
                view.selection.pull!!
                    .copy(threads = listOf(thread.copy(canReply = false)))
                    .offers(ForgeOperation.REPLY, thread.id)
            )
            assertFalse(
                view.selection.pull!!
                    .copy(threads = listOf(thread.copy(canResolve = false)))
                    .offers(ForgeOperation.RESOLVE, thread.id)
            )
        }
    }

    @Test
    fun optionalReviewsAndChecksDoNotPreventMergeConfirmation() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull { put("review", JsonNull) })
            open(ForgeTab.PULLS, "42")
            val pull = view.selection.pull!!
            val row = pull.summary.copy(review = "approved")
            val check = pull.checks.single()
            val draft = form(ForgeOperation.MERGE) { copy(method = "merge") }
            fun allowed(value: PullDetail) {
                val shown = view.copy(selection = view.selection.copy(pull = value))
                assertNull(draft.problem(shown))
            }
            allowed(pull)
            allowed(pull.copy(checks = emptyList(), truncated = true))
            allowed(pull.copy(summary = row, requestedReviewers = listOf(ForgePerson("alex"))))
            allowed(pull.copy(summary = row, requestedTeams = listOf(ForgeTeam("team"))))
            val none = ForgeChecks("none", ForgeCounts(0, 0, 0, 0))
            allowed(pull.copy(summary = row.copy(checks = none), checks = emptyList()))
            val skipped = ForgeChecks("passed", ForgeCounts(0, 0, 0, 1))
            allowed(
                pull.copy(
                    summary = row.copy(checks = skipped),
                    checks = listOf(check.copy(state = "skipped")),
                )
            )
            val many = ForgeChecks("passed", ForgeCounts(101, 0, 0, 0))
            allowed(
                pull.copy(
                    summary = row.copy(checks = many),
                    checks = List(100) { check },
                    truncated = true,
                )
            )
            val failed = ForgeChecks("failed", ForgeCounts(0, 1, 0, 0))
            val optional =
                pull.copy(
                    summary = row.copy(mergeable = "unstable", checks = failed),
                    checks = listOf(check.copy(state = "failed", result = "failed")),
                )
            allowed(optional)
            assertNotNull(
                optional.copy(summary = optional.summary.copy(mergeable = "blocked")).mergeProblem()
            )
            store.submit(draft)
            flush()
            assertNotNull(view.question)
        }
    }

    @Test
    fun mergeRechecksAnOldPullBeforeAskingForConfirmation() = runTest {
        for (outcome in listOf("conflicting", "clean", "failure")) with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull())
            open(ForgeTab.PULLS, "42")
            assertNull(calls("pullRequest").single()["refresh"])
            time.testScheduler.advanceTimeBy(600_000)
            val draft = form(ForgeOperation.MERGE) { copy(method = "merge") }
            when (outcome) {
                "failure" -> fake.failNext("forge.pullRequest", "forge_failed", "Cannot check")
                "clean" ->
                    script.enqueue("pullRequest", script.mergeablePull { put("base", "develop") })
                else ->
                    script.enqueue(
                        "pullRequest",
                        script.mergeablePull { put("mergeable", outcome) },
                    )
            }
            store.submit(draft)
            assertTrue(Part.DETAIL in view.busy)
            flush()
            assertEquals(JsonPrimitive(true), calls("pullRequest").last()["refresh"])
            assertTrue(calls("merge").isEmpty())
            when (outcome) {
                "conflicting" -> {
                    assertNull(view.question)
                    assertEquals("Resolve conflicts with main", draft.problem(view))
                }
                "failure" -> {
                    assertNull(view.question)
                    assertNotNull(view.errors[Part.DETAIL])
                    store.retry(Part.DETAIL)
                    flush()
                    assertNotNull(view.question)
                    assertTrue(calls("merge").isEmpty())
                }
                "clean" -> {
                    val question = view.question!!
                    time.testScheduler.advanceTimeBy(600_000)
                    assertSame(question, view.question)
                    store.confirm(question)
                    flush()
                    assertEquals(JsonPrimitive("develop"), calls("merge").single()["expectedBase"])
                }
            }
        }
    }

    @Test
    fun mergeConflictReloadsTheNewBaseWithoutMergingIt() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull { put("base", "develop") })
            open(ForgeTab.PULLS, "42")
            store.submit(form(ForgeOperation.MERGE) { copy(method = "merge") })
            flush()
            val question = view.question!!
            pull {
                put("state", "open")
                put("mergeable", "unknown")
                put("base", "main")
            }
            fake.failNext("forge.merge", "forge_conflict", "The base changed.")
            store.confirm(question)
            flush()
            assertEquals(JsonPrimitive("develop"), calls("merge").single()["expectedBase"])
            assertTrue(view.notice!!.contains("forge_conflict"))
            assertEquals("main", view.selection.pull!!.summary.base)
            assertNull(view.question)
        }
    }

    @Test
    fun mergeMethodsConfirmationAndHeadGuards() = runTest {
        for (method in listOf("merge", "squash", "rebase")) with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull())
            open(ForgeTab.PULLS, "42")
            val draft =
                form(ForgeOperation.MERGE) {
                    copy(method = method, title = " Title ", body = "Message")
                }
            store.submit(draft)
            flush()
            val q = view.question!!
            store.dismissQuestion()
            store.confirm(q)
            flush()
            assertTrue(calls("merge").isEmpty())
            store.submit(draft)
            flush()
            val confirm = view.question!!
            val base = view.selection.pull!!.summary.base
            store.confirm(confirm)
            store.confirm(confirm)
            flush()
            val params = calls("merge").single()
            assertEquals(JsonPrimitive(method), params["method"])
            assertEquals(JsonPrimitive(base), params["expectedBase"])
            assertEquals(JsonPrimitive("a".repeat(40)), params["expectedHead"])
            assertEquals(if (method == "rebase") null else JsonPrimitive("Title"), params["title"])
            assertEquals(
                if (method == "rebase") null else JsonPrimitive("Message"),
                params["message"],
            )
            assertTrue(view.notice!!.contains("a".repeat(40)))
            assertFalse(view.offers(ForgeOperation.CLOSE))
            assertFalse(view.offers(ForgeOperation.REOPEN))
        }
    }

    @Test
    fun reviewRequestsNeedSupportAndSendOnlyTheConfirmedNames() = runTest {
        for (supported in listOf(false, true)) with(Fixture(this)) {
            if (supported) fake.features += "review-requests"
            fun detail(waiting: Boolean) = pull {
                putJsonObject("viewer") {
                    put("canEdit", true)
                    put("canMerge", true)
                    put("canReview", false)
                    put("canRequestReviews", true)
                }
                if (waiting) {
                    putJsonArray("requestedTeams") { addJsonObject { put("slug", "web") } }
                    putJsonArray("requestedReviewers") { addJsonObject { put("login", "sky") } }
                }
            }
            detail(false)
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            store.work.follow(fake, "office")
            store.begin(ForgeOperation.ASK, view)
            flush()
            if (!supported) {
                assertNull(view.form)
                return@with
            }
            assertEquals(JsonPrimitive(true), calls("choices").last()["reviewers"])
            store.cancelForm()
            detail(false)
            val refresh = fake.hold("forge.choices")
            store.refresh()
            flush()
            store.begin(ForgeOperation.ASK, view)
            flush()
            refresh.complete(Unit)
            flush()
            assertEquals(2, calls("choices").size)
            assertEquals(JsonPrimitive(true), calls("choices").last()["reviewers"])
            val form = view.form!!
            store.update(form, form.copy(reviewers = listOf("sky", "example/web")))
            assertTrue(calls("requestReviews").isEmpty())
            assertTrue(store.work.kept().isEmpty())
            fun send(waiting: Boolean) {
                script.enqueue("requestReviews", script.example("requestReviews"))
                detail(waiting)
            }
            send(true)
            store.submit(view.form!!)
            flush()
            val sent = calls("requestReviews").single()
            assertEquals(JsonPrimitive("sky"), sent.getValue("reviewers").jsonArray.single())
            assertEquals(JsonPrimitive("web"), sent.getValue("teams").jsonArray.single())
            assertEquals(listOf(ForgeTeam("web")), view.selection.pull!!.requestedTeams)
            assertNull(view.notice)
            send(false)
            store.begin(ForgeOperation.WITHDRAW, view, reviewer = "sky")
            flush()
            assertEquals(JsonPrimitive(true), calls("requestReviews").last()["remove"])
            send(true)
            store.begin(ForgeOperation.AGAIN, view, reviewer = "sky")
            flush()
            assertEquals(3, calls("requestReviews").size)
            assertEquals(JsonPrimitive(false), calls("requestReviews").last()["remove"])
        }
    }

    @Test
    fun draftBranchAutomaticMergingAndCloseReopen() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            for (action in listOf(ForgeOperation.READY, ForgeOperation.DRAFT)) {
                time.testScheduler.advanceTimeBy(401)
                store.begin(action, view)
                flush()
                assertEquals(
                    JsonPrimitive(action == ForgeOperation.DRAFT),
                    calls("setDraft").last()["draft"],
                )
            }
            pull {
                put("state", "open")
                put("mergeable", "behind")
            }
            store.refresh()
            flush()
            store.begin(ForgeOperation.UPDATE, view)
            flush()
            assertEquals("Updating the branch on GitHub.", view.notice)
            assertEquals(
                JsonPrimitive("a".repeat(40)),
                calls("updateBranch").single()["expectedHead"],
            )
            store.submit(form(ForgeOperation.ENABLE) { copy(method = "squash") })
            flush()
            assertTrue(view.notice!!.contains("squash"))
            assertTrue(view.offers(ForgeOperation.DISABLE))
            time.testScheduler.advanceTimeBy(401)
            store.begin(ForgeOperation.DISABLE, view)
            flush()
            val disabled = calls("setAutoMerge").last()
            assertFalse("method" in disabled || "expectedHead" in disabled)
            store.begin(ForgeOperation.CLOSE, view)
            assertTrue(calls("setPullRequestState").isEmpty())
            store.confirm(view.question!!)
            flush()
            time.testScheduler.advanceTimeBy(401)
            store.begin(ForgeOperation.REOPEN, view)
            flush()
            assertEquals(
                listOf("closed", "open"),
                calls("setPullRequestState").map { it.getValue("state").jsonPrimitive.content },
            )
        }
    }

    @Test
    fun changedHeadOrConnectionRetiresEveryGuardedActionBeforeWorker() = runTest {
        for ((action, name) in
            mapOf(
                ForgeOperation.MERGE to "merge",
                ForgeOperation.UPDATE to "updateBranch",
                ForgeOperation.REVIEW to "review",
                ForgeOperation.LINE to "lineComment",
                ForgeOperation.ENABLE to "setAutoMerge",
            )) for (change in
            listOf(
                "connection",
                "head",
                "item",
                "lock",
                "machine",
                "project",
                "epoch",
                "login",
                "repository",
            )) with(Fixture(this)) {
            if (action == ForgeOperation.MERGE)
                script.enqueue("pullRequest", script.mergeablePull())
            else
                pull {
                    put("state", "open")
                    put("mergeable", "behind")
                }
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            if (action == ForgeOperation.LINE) {
                patchLines()
                store.choose(view, "new", 10)
            }
            if (action.draft) store.submit(form(action) { copy(method = "merge", body = "Test") })
            else store.begin(action, view)
            if (action == ForgeOperation.MERGE) flush()
            view.question?.let(store::confirm)
            assertTrue(store.work.pending.value.isNotEmpty())
            when (change) {
                "connection" -> {
                    fake.drop()
                    fake.connect()
                }
                "head" -> {
                    pull { put("headCommit", "b".repeat(40)) }
                    store.refresh()
                }
                "item" -> store.open("43")
                "lock" -> store.foreground(null)
                "machine" -> store.close()
                "project" -> fake.change(FakeMachine.project(id, "other"))
                "epoch" -> fake.restart()
                "login" -> {
                    script.enqueue(
                        "account",
                        script.example("account").patch { put("login", "another") },
                    )
                    store.refresh()
                }
                "repository" -> {
                    val page = script.example("pullRequest")
                    script.enqueue(
                        "pullRequest",
                        page.patch {
                            put(
                                "repository",
                                page.getValue("repository").jsonObject.patch {
                                    put("name", "changed")
                                },
                            )
                        },
                    )
                    store.refresh()
                }
            }
            flush()
            assertTrue("$name $change", calls(name).isEmpty())
        }
    }

    @Test
    fun refusedMergeNeverFallsBackAndUncertainMergeStaysBlocked() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull())
            open(ForgeTab.PULLS, "42")
            fake.failNext("forge.merge", "merge_refused", "[reason](https://example.invalid)\u202e")
            val draft = form(ForgeOperation.MERGE) { copy(method = "merge") }
            store.submit(draft)
            flush()
            store.confirm(view.question!!)
            flush()
            assertTrue(view.notice!!.contains("merge_refused"))
            assertFalse(view.stale)
            assertTrue(calls("setAutoMerge").isEmpty())
            time.testScheduler.advanceTimeBy(401)
            fake.failNext(
                "forge.merge",
                "forge_failed",
                "The pull request may have merged. Load it again.",
            )
            store.submit(draft)
            flush()
            store.confirm(view.question!!)
            flush()
            assertTrue(view.stale)
            store.refresh()
            flush()
            store.submit(view.form!!)
            assertNull(view.question)
            assertEquals(2, calls("merge").size)
        }
    }

    private fun Fixture.merged(title: String = "Add search") = pull {
        put("state", "merged")
        put("title", title)
        putJsonObject("viewer") {
            put("canEdit", false)
            put("canMerge", false)
            put("canReview", false)
            put("canRevert", true)
        }
    }

    @Test
    fun revertUsesTheNumberWhenTheTitleWouldBeTooLong() = runTest {
        with(Fixture(this)) {
            fake.features += GITHUB_REVERT
            merged("a".repeat(256))
            open(ForgeTab.PULLS, "42")
            val draft = form(ForgeOperation.REVERT)
            assertEquals("Revert #42", draft.title)
            assertNull(draft.problem(view))
        }
    }

    @Test
    fun revertNeedsSupportAndPermissionAndOpensTheNewPull() = runTest {
        with(Fixture(this)) {
            merged()
            open(ForgeTab.PULLS, "42")
            assertFalse(view.offers(ForgeOperation.REVERT))
        }
        with(Fixture(this)) {
            fake.features += GITHUB_REVERT
            merged()
            open(ForgeTab.PULLS, "42")
            val current = view.selection.pull!!
            assertTrue(view.offers(ForgeOperation.REVERT))
            assertFalse(
                current
                    .copy(viewer = current.viewer.copy(canRevert = false))
                    .offers(ForgeOperation.REVERT)
            )
            assertFalse(
                current
                    .copy(summary = current.summary.copy(state = "open"))
                    .offers(ForgeOperation.REVERT)
            )
            val draft =
                form(ForgeOperation.REVERT) {
                    assertEquals("Revert \"Add search\"", title)
                    assertEquals("Reverts #42.", body)
                    assertFalse(asDraft)
                    copy(asDraft = true, body = "Undo", title = "Take back")
                }
            assertNotNull(draft.copy(title = " ").problem(view))
            script.enqueue("revertPullRequest", script.example("revertPullRequest"))
            pull { put("number", 43) }
            val gate = fake.hold("forge.revertPullRequest")
            store.submit(draft)
            flush()
            store.update(draft, draft.copy(title = "Later", body = "Later", asDraft = false))
            assertSame(draft, view.form)
            assertTrue(store.back())
            assertSame(draft, view.form)
            store.cancelForm()
            assertSame(draft, view.form)
            gate.complete(Unit)
            flush()
            val params = calls("revertPullRequest").single()
            assertEquals(JsonPrimitive(true), params["draft"])
            assertEquals(JsonPrimitive("Undo"), params["body"])
            assertEquals(JsonPrimitive("Take back"), params["title"])
            assertEquals("43", view.item)
            assertEquals(43, view.selection.pull?.summary?.number)
            assertNull(view.notice)
        }
    }

    @Test
    fun revertConflictKeepsTheOriginalPullAndTheForm() = runTest {
        with(Fixture(this)) {
            fake.features += GITHUB_REVERT
            merged()
            open(ForgeTab.PULLS, "42")
            val draft = form(ForgeOperation.REVERT) { copy(body = "Undo") }
            fake.failNext("forge.revertPullRequest", "forge_conflict", "GitHub found conflicts.")
            merged()
            store.submit(draft)
            flush()
            assertEquals("42", view.item)
            assertEquals("Undo", view.form?.body)
            assertTrue(view.notice!!.contains("GitHub found conflicts."))
            assertEquals(1, calls("revertPullRequest").size)
        }
    }

    @Test
    fun pullEditPreservesLongTitlesAndCutDescriptions() = runTest {
        with(Fixture(this)) {
            pull {
                put("title", "a".repeat(300))
                put("cut", false)
            }
            open(ForgeTab.PULLS, "42")
            val draft = form(ForgeOperation.EDIT) { copy(body = "My text") }
            assertNull(draft.problem(view))
            assertFalse("title" in draft.request().params)
            pull {
                put("cut", true)
                put("updatedAt", 99)
            }
            store.refresh()
            flush()
            val latest = Original(view.selection.pull!!)
            assertSame(draft, draft.compare(latest))
            assertNotNull(draft.problem(view))
            store.cancelForm(true)
            val title = form(ForgeOperation.EDIT) { copy(title = " New ") }
            store.submit(title)
            flush()
            val params = calls("editPullRequest").single()
            assertFalse("body" in params)
            assertEquals(JsonPrimitive(99), params["expectedUpdatedAt"])
            assertEquals(JsonPrimitive("New"), params["title"])
        }
    }

    @Test
    fun pullCommentAndReviewKeepNewerTextAndNeverMoveAfterReturn() = runTest {
        for (action in listOf(ForgeOperation.COMMENT, ForgeOperation.REVIEW)) for (leave in
            listOf(false, true)) with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val method = if (action == ForgeOperation.COMMENT) "addComment" else "review"
            val gate = fake.hold("forge.$method")
            val draft = form(action) { copy(body = "First") }
            store.submit(draft)
            flush()
            store.update(draft, draft.copy(body = "New text"))
            if (leave) {
                store.cancelForm()
                store.open("43")
                flush()
                store.open("42")
                flush()
                store.begin(action, view)
                assertNull(view.form)
            }
            gate.complete(Unit)
            flush()
            assertTrue(view.stale)
            assertEquals("42", view.item)
            assertEquals("New text", store.work.drafts.value[draft.key]!!.body)
            if (leave) assertNull(view.form)
            store.refresh()
            flush()
            assertEquals(1, calls(method).size)
        }
    }

    @Test
    fun pullConflictKeepsTimestampAndRefreshesOnceAndNeverTreatsFailureAsAnEdit() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val draft = form(ForgeOperation.EDIT) { copy(title = "My title") }
            fake.failNext("forge.editPullRequest", "forge_conflict", "Changed on GitHub")
            pull {
                put("updatedAt", 123)
                put("title", "Server title")
            }
            store.submit(draft)
            flush()
            assertEquals(2, calls("account").size)
            assertEquals(2, calls("pullRequest").size)
            assertEquals(draft.original, view.form!!.original)
            assertTrue(view.notice!!.contains("Changed on GitHub"))
            store.submit(view.form!!)
            flush()
            assertEquals(1, calls("editPullRequest").size)
            val current = view.form!!
            store.update(current, current.compare(Original(view.selection.pull!!)))
            fake.failNext("forge.pullRequest", "forge_failed", "Unavailable")
            store.submit(view.form!!)
            flush()
            assertEquals(JsonPrimitive(123), calls("editPullRequest").last()["expectedUpdatedAt"])
            assertEquals("Change saved.", view.notice)
            assertNotNull(view.errors[Part.DETAIL])
            assertNull(view.form)
        }
    }

    @Test
    fun mergeChoiceExpiresAndMethodMemoryIsOnlyForOfferedMethods() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull())
            open(ForgeTab.PULLS, "42")
            val first = form(ForgeOperation.MERGE) { copy(method = "squash", body = "Message") }
            store.submit(first)
            flush()
            val question = view.question!!
            script.enqueue("pullRequest", script.mergeablePull("b".repeat(40)))
            store.refresh()
            flush()
            store.confirm(question)
            store.submit(first)
            assertNull(view.question)
            assertTrue(calls("merge").isEmpty())
            store.update(first, first.copy(commit = "b".repeat(40), method = ""))
            val next = view.form!!
            assertNotNull(next.problem(view))
            store.update(next, next.copy(method = "squash"))
            store.submit(view.form!!)
            flush()
            store.confirm(view.question!!)
            flush()
            assertEquals(JsonPrimitive("Message"), calls("merge").single()["message"])
            store.back()
            flush()
            script.enqueue("pullRequest", script.mergeablePull { put("number", 43) })
            store.open("43")
            flush()
            assertEquals("squash", form(ForgeOperation.MERGE).method)
            store.cancelForm(true)
            script.enqueue(
                "pullRequest",
                script.mergeablePull {
                    put("number", 43)
                    put("mergeMethods", JsonArray(listOf(JsonPrimitive("merge"))))
                },
            )
            store.refresh()
            flush()
            assertEquals("", form(ForgeOperation.MERGE).method)
        }
    }

    @Test
    fun pullPermissionsAndStateGateEachControl() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val original = view.selection.pull!!
            val open =
                original.copy(
                    summary = original.summary.copy(state = "open", mergeable = "unknown")
                )
            assertTrue(open.offers(ForgeOperation.MERGE))
            assertTrue(open.offers(ForgeOperation.ENABLE))
            assertFalse(open.offers(ForgeOperation.UPDATE))
            assertFalse(
                open
                    .copy(summary = open.summary.copy(mergeable = "clean"))
                    .offers(ForgeOperation.ENABLE)
            )
            for (action in listOf(ForgeOperation.MERGE, ForgeOperation.ENABLE)) {
                assertFalse(open.copy(mergeMethods = emptyList()).offers(action))
                assertFalse(open.copy(viewer = open.viewer.copy(canMerge = false)).offers(action))
            }
            assertFalse(original.offers(ForgeOperation.UPDATE))
            assertFalse(original.offers(ForgeOperation.ENABLE))
            assertFalse(original.offers(ForgeOperation.DRAFT))
            assertFalse(open.offers(ForgeOperation.READY))
            assertFalse(open.offers(ForgeOperation.REOPEN))
            val closed = open.copy(summary = open.summary.copy(state = "closed"))
            assertFalse(closed.offers(ForgeOperation.CLOSE))
            assertFalse(closed.offers(ForgeOperation.ENABLE))
            assertFalse(closed.offers(ForgeOperation.MERGE))
            assertTrue(closed.offers(ForgeOperation.REOPEN))
        }
    }

    @Test
    fun partialLineAndTimedOutReviewStayDistinctFromRefusal() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "old", 5)
            fake.failNext(
                "forge.lineComment",
                "forge_failed",
                "Posted the line comment. Load the pull request again.",
            )
            store.submit(form(ForgeOperation.LINE) { copy(body = "Posted") })
            flush()
            assertNull(view.form)
            assertTrue(view.notice!!.contains("Posted the line comment"))
            val draft = form(ForgeOperation.REVIEW) { copy(body = "Review") }
            fake.failNext("forge.review", "unknown_method", "Missing")
            store.submit(draft)
            flush()
            assertTrue(view.tooOld)
            time.testScheduler.advanceTimeBy(401)
            val gate = fake.hold("forge.review")
            store.submit(draft)
            flush()
            time.testScheduler.advanceTimeBy(45000)
            flush()
            assertTrue(view.notice!!.contains("may have happened"))
            gate.complete(Unit)
            store.refresh()
            flush()
            assertEquals("Review", view.form!!.body)
            store.submit(view.form!!)
            flush()
            assertEquals(2, calls("review").size)
        }
    }

    @Test
    fun regressionOppositeControlsShareOneGesture() = runTest {
        for ((first, second, method) in
            listOf(
                Triple(ForgeOperation.READY, ForgeOperation.DRAFT, "setDraft"),
                Triple(ForgeOperation.RESOLVE, ForgeOperation.UNRESOLVE, "resolveThread"),
                Triple(ForgeOperation.CLOSE, ForgeOperation.REOPEN, "setPullRequestState"),
                Triple(ForgeOperation.ENABLE, ForgeOperation.DISABLE, "setAutoMerge"),
            )) with(Fixture(this)) {
            if (first == ForgeOperation.ENABLE)
                pull {
                    put("state", "open")
                    put("mergeable", "behind")
                }
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            fun act(action: ForgeOperation) {
                store.begin(
                    action,
                    view,
                    thread = if (method == "resolveThread") "thread-2" else null,
                )
                view.form?.let {
                    store.update(it, it.copy(method = "merge"))
                    store.submit(view.form!!)
                }
                view.question?.let(store::confirm)
                flush()
            }
            act(first)
            time.testScheduler.advanceTimeBy(80)
            act(second)
            assertEquals(method, 1, calls(method).size)
            time.testScheduler.advanceTimeBy(321)
            act(second)
            assertEquals(method, 2, calls(method).size)
            time.testScheduler.advanceTimeBy(80)
            act(first)
            assertEquals(method, 2, calls(method).size)
            assertNull(view.question)
            assertNull(view.form)
        }
    }

    @Test
    fun regressionReviewUsesSubmittedValues() = runTest {
        for (edited in listOf(false, true)) with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val gate = fake.hold("forge.review")
            val draft = form(ForgeOperation.REVIEW) { copy(body = "Once") }
            store.submit(draft)
            flush()
            if (edited) store.update(draft, draft.copy(body = "Other"))
            store.update(view.form!!, view.form!!.copy(body = "Once", event = "comment"))
            if (!edited) assertSame(draft, view.form)
            gate.complete(Unit)
            flush()
            time.testScheduler.advanceTimeBy(401)
            view.form?.let { store.submit(it) }
            flush()
            assertEquals(1, calls("review").size)
            assertNull(view.form)
            assertNull(store.work.drafts.value[draft.key])
        }
    }

    @Test
    fun regressionUncertainCommentCannotReplayAfterEditingBack() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val gate = fake.hold("forge.addComment")
            fake.failNext("forge.addComment", "forge_failed", "The change may have happened.")
            val draft = form(ForgeOperation.COMMENT) { copy(body = "first") }
            store.submit(draft)
            flush()
            store.update(draft, draft.copy(body = "first!"))
            gate.complete(Unit)
            flush()
            store.refresh()
            flush()
            time.testScheduler.advanceTimeBy(401)
            assertEquals("first!", view.form!!.body)
            store.update(view.form!!, view.form!!.copy(body = "first"))
            store.cancelForm()
            store.begin(ForgeOperation.COMMENT, view)
            store.submit(view.form!!)
            flush()
            assertEquals(1, calls("addComment").size)
            assertNotNull(view.form!!.problem(view))
            store.update(view.form!!, view.form!!.copy(body = "different"))
            assertNull(view.form!!.problem(view))
        }
    }

    @Test
    fun regressionChangedHeadBypassesCachedPatch() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            val next = "b".repeat(40)
            pull { put("headCommit", next) }
            store.refresh()
            flush()
            assertNull(view.inspected)
            assertNull(view.selection.path)
            val gate = fake.hold("forge.fileDiff")
            store.openFile("lib/a")
            flush()
            assertNull(view.inspected)
            assertEquals(JsonPrimitive(true), calls("fileDiff").last()["refresh"])
            gate.complete(Unit)
            flush()
            assertEquals(next, view.inspected)
        }
    }

    @Test
    fun regressionAcceptedReviewOnlyClearsSubmittedLines() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "new", 11)
            store.pend(form(ForgeOperation.LINE) { copy(body = "Pending") })
            val gate = fake.hold("forge.review")
            val draft = form(ForgeOperation.REVIEW) { copy(body = "First") }
            store.submit(draft)
            flush()
            store.update(draft, draft.copy(body = "Second"))
            gate.complete(Unit)
            flush()
            val kept = view.form!!
            assertEquals("Second", kept.body)
            assertFalse(kept.sent)
            assertTrue(kept.lines.isEmpty())
            assertNull(store.work.pendingReview)
            store.update(kept, kept.copy(body = "Third"))
            assertEquals("Third", view.form!!.body)
        }
    }

    @Test
    fun regressionConflictReloadsWhileTyping() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val gate = fake.hold("forge.editPullRequest")
            fake.failNext("forge.editPullRequest", "forge_conflict", "Another edit")
            val draft = form(ForgeOperation.EDIT) { copy(title = "First") }
            store.submit(draft)
            flush()
            store.update(draft, draft.copy(title = "Second"))
            pull {
                put("updatedAt", 77)
                put("title", "New")
            }
            gate.complete(Unit)
            flush()
            assertEquals(2, calls("account").size)
            assertEquals(2, calls("pullRequest").size)
            assertEquals(77L, view.selection.pull!!.summary.updatedAt)
            assertEquals("Second", view.form!!.title)
            assertEquals(draft.original, view.form!!.original)
            assertTrue(view.form!!.conflict)
            assertTrue(view.notice!!.contains("Another edit"))
        }
    }

    @Test
    fun regressionRefusalVisibleWhileTyping() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val gate = fake.hold("forge.review")
            fake.failNext("forge.review", "forge_forbidden", "Permission changed")
            val draft = form(ForgeOperation.REVIEW) { copy(body = "First") }
            store.submit(draft)
            flush()
            store.update(draft, draft.copy(body = "Second"))
            val next = view.form
            gate.complete(Unit)
            flush()
            assertEquals("forge_forbidden · Permission changed", view.notice)
            assertSame(next, view.form)
            assertEquals("Second", view.form!!.body)
        }
    }

    @Test
    fun pullActionStateAndPermissionMatrix() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val pull = view.selection.pull!!
            for (state in listOf("open", "draft", "closed", "merged")) for (permission in
                listOf(false, true)) for (auto in listOf(false, true)) for (status in
                listOf("clean", "behind", "unknown")) for (methods in
                listOf(emptyList(), listOf("merge"))) {
                val current =
                    pull.copy(
                        summary =
                            pull.summary.copy(state = state, mergeable = status, autoMerge = auto),
                        mergeMethods = methods,
                        viewer = PullViewer(permission, permission, !permission),
                    )
                val offered = buildSet {
                    add(ForgeOperation.COMMENT)
                    add(ForgeOperation.LINE)
                    add(ForgeOperation.REVIEW)
                    if (permission) add(ForgeOperation.EDIT)
                    if (auto) add(ForgeOperation.DISABLE)
                    if (state == "closed") add(ForgeOperation.REOPEN)
                    if (state == "draft") add(ForgeOperation.READY)
                    if (state == "open") {
                        add(ForgeOperation.DRAFT)
                        if (status == "behind") add(ForgeOperation.UPDATE)
                        if (permission && methods.isNotEmpty() && !auto && status != "clean")
                            add(ForgeOperation.ENABLE)
                    }
                    if (state == "draft" || state == "open") {
                        add(ForgeOperation.CLOSE)
                        if (permission && methods.isNotEmpty()) add(ForgeOperation.MERGE)
                    }
                }
                assertEquals(
                    "$state $permission $auto $status $methods",
                    offered,
                    ForgeOperation.entries.filter { current.offers(it) }.toSet(),
                )
            }
            val original = pull.threads.single()
            for (reply in listOf(false, true)) for (resolve in listOf(false, true)) for (resolved in
                listOf(false, true)) {
                val thread =
                    original.copy(canReply = reply, canResolve = resolve, resolved = resolved)
                val current = pull.copy(threads = listOf(thread))
                assertEquals(reply, current.offers(ForgeOperation.REPLY, thread.id))
                assertEquals(
                    resolve && !resolved,
                    current.offers(ForgeOperation.RESOLVE, thread.id),
                )
                assertEquals(
                    resolve && resolved,
                    current.offers(ForgeOperation.UNRESOLVE, thread.id),
                )
                for (action in
                    listOf(
                        ForgeOperation.REPLY,
                        ForgeOperation.RESOLVE,
                        ForgeOperation.UNRESOLVE,
                    )) {
                    assertFalse(current.offers(action, "review_1"))
                    assertFalse(
                        current.copy(threads = listOf(thread, thread)).offers(action, thread.id)
                    )
                    assertFalse(
                        current
                            .copy(threads = listOf(thread.copy(id = "bad!")))
                            .offers(action, "bad!")
                    )
                }
            }
        }
    }

    @Test
    fun pullFormBoundariesAndOmittedFields() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull())
            open(ForgeTab.PULLS, "42")
            val pull = view.selection.pull!!
            val shown =
                view.copy(
                    selection =
                        view.selection.copy(pull = pull.copy(viewer = PullViewer(true, true, true)))
                )
            val head = pull.summary.headCommit
            val anchor = Anchor("lib/a", "new", 1)
            val title = "🐳".repeat(256)
            val description = "🐳".repeat(65536)
            val comment = "🐳".repeat(65503)
            fun draft(action: ForgeOperation) =
                ForgeForm(FormKey(store.place()!!, action), commit = head)
            fun bad(form: ForgeForm) {
                assertNotNull(form.action.name, form.problem(shown))
            }
            fun good(form: ForgeForm) {
                assertNull(form.action.name, form.problem(shown))
            }
            val line = draft(ForgeOperation.LINE).copy(anchor = anchor, body = comment)
            good(line)
            bad(line.copy(anchor = null))
            bad(line.copy(anchor = anchor.copy(line = 0)))
            assertNotNull(line.problem(shown.copy(anchor = anchor.copy(line = 2))))
            assertNull(line.problem(shown.copy(anchor = anchor)))
            val pending = PendingLine(head, ReviewLine(anchor, "Text"))
            val review = draft(ForgeOperation.REVIEW).copy(body = comment)
            val approval = review.copy(event = "approve", body = "")
            good(approval)
            good(review.copy(event = "request-changes"))
            bad(review.copy(event = "other"))
            bad(review.copy(body = ""))
            bad(approval.copy(event = "request-changes"))
            bad(approval.copy(body = " "))
            bad(approval.copy(body = FORGE_FOOTER))
            good(review.copy(lines = List(50) { pending }))
            bad(review.copy(lines = List(51) { pending }))
            bad(review.copy(lines = listOf(pending.copy(commit = "b".repeat(40)))))
            bad(
                review.copy(
                    lines = listOf(pending.copy(line = ReviewLine(anchor.copy(side = "both"), "x")))
                )
            )
            bad(review.copy(lines = listOf(pending.copy(line = ReviewLine(anchor, " ")))))
            bad(review.copy(sent = true))
            bad(review.copy(refusals = mapOf("pending-0" to "Too long")))
            assertNotNull(approval.problem(view))
            assertNotNull(review.copy(event = "request-changes").problem(view))
            assertNotNull(review.problem(shown.copy(selection = Selection())))
            for (form in
                listOf(
                    review,
                    line,
                    draft(ForgeOperation.COMMENT),
                    draft(ForgeOperation.REPLY)
                        .copy(key = FormKey(store.place()!!, ForgeOperation.REPLY, "thread-2")),
                )) {
                good(form.copy(body = comment))
                for (text in listOf(comment + " ", "x\u0000", "\u0007", " ", FORGE_FOOTER)) bad(
                    form.copy(body = text)
                )
            }
            val edit =
                draft(ForgeOperation.EDIT)
                    .copy(
                        original = Original(pull),
                        title = pull.summary.title,
                        body = if (pull.cut) "" else pull.body,
                    )
            bad(edit)
            val merge = draft(ForgeOperation.MERGE).copy(method = "squash")
            for (form in listOf(merge, edit)) {
                good(form.copy(title = title))
                for (value in listOf(" ", "x\n", "x\u0000", title + "x")) bad(
                    form.copy(title = value)
                )
                if (form === merge || !pull.cut) {
                    good(form.copy(body = description))
                    bad(form.copy(body = description + " "))
                    bad(form.copy(body = "x\u0000"))
                }
            }
            val cut = pull.copy(cut = true)
            val cutEdit = edit.copy(original = Original(cut), title = "New", body = "")
            val cutView = shown.copy(selection = shown.selection.copy(pull = cut))
            assertNull(cutEdit.problem(cutView))
            assertNotNull(cutEdit.copy(body = "cut").problem(cutView))
            assertFalse("body" in cutEdit.request().params)
            bad(edit.copy(title = "New", conflict = true))
            bad(edit.copy(title = "New", original = Original(pull).copy(updatedAt = 99)))
            val enable = draft(ForgeOperation.ENABLE).copy(method = "merge")
            val open =
                shown.copy(
                    selection =
                        shown.selection.copy(
                            pull =
                                pull.copy(
                                    summary =
                                        pull.summary.copy(state = "open", mergeable = "unknown")
                                )
                        )
                )
            assertNull(enable.problem(open))
            assertNotNull(enable.copy(method = "").problem(open))
            bad(merge.copy(method = "other"))
            for (form in listOf(line, review, merge, enable, draft(ForgeOperation.UPDATE))) {
                val behind =
                    open.copy(
                        selection =
                            open.selection.copy(
                                pull =
                                    open.selection.pull!!.copy(
                                        summary =
                                            pull.summary.copy(state = "open", mergeable = "behind"),
                                        viewer = PullViewer(true, true, true),
                                    )
                            )
                    )
                if (form === merge) assertNotNull(form.problem(behind))
                else assertNull(form.problem(behind))
                assertNotNull(form.copy(commit = null).problem(behind))
                assertNotNull(form.copy(commit = "b".repeat(40)).problem(behind))
            }
            for (method in listOf("merge", "squash", "rebase")) for (t in
                listOf("", " Title ")) for (message in listOf("", " Details ")) {
                val params = merge.copy(method = method, title = t, body = message).request().params
                assertEquals(
                    if (method != "rebase" && t.isNotEmpty()) JsonPrimitive("Title") else null,
                    params["title"],
                )
                assertEquals(
                    if (method != "rebase" && message.isNotEmpty()) JsonPrimitive(message)
                    else null,
                    params["message"],
                )
            }
        }
    }

    @Test
    fun pullConfirmationAndDispatchRequireTheExactView() = runTest {
        with(Fixture(this)) {
            script.enqueue("pullRequest", script.mergeablePull())
            open(ForgeTab.PULLS, "42")
            val merge = form(ForgeOperation.MERGE) { copy(method = "merge") }
            val place = merge.place
            val stale = view.copy()
            store.submit(merge, stale)
            store.submit(merge.copy())
            assertNull(view.question)
            store.work.start(merge)
            store.submit(merge)
            assertNull(view.question)
            store.work.finish(place)
            store.submit(merge)
            flush()
            val q = view.question!!
            store.submit(merge)
            assertSame(q, view.question)
            assertTrue(store.eligible(q))
            assertFalse(store.eligible(q, view.copy(leaving = true)))
            assertFalse(store.eligible(q, view.copy(form = merge.copy())))
            val pull = view.selection.pull!!
            assertFalse(
                store.eligible(q, view.copy(selection = view.selection.copy(pull = pull.copy())))
            )
            val denied = pull.copy(viewer = pull.viewer.copy(canMerge = false))
            val request =
                Submission(
                    merge,
                    q.connection,
                    q.version,
                    null,
                    null,
                    q.foreground,
                    q.visit,
                    denied,
                )
            assertFalse(
                store.eligible(request, view.copy(selection = view.selection.copy(pull = denied)))
            )
            store.work.start(merge)
            store.confirm(q)
            flush()
            assertTrue(calls("merge").isEmpty())
            store.work.finish(place)
            store.submit(merge)
            flush()
            val second = view.question!!
            store.work.discard(merge)
            store.confirm(second)
            assertTrue(view.notice!!.contains("expired"))
            assertTrue(store.work.pending.value.isEmpty())
            store.cancelForm()
            store.submit(ForgeForm(FormKey(place, ForgeOperation.READY)))
            flush()
            assertTrue(calls("setDraft").isEmpty())
            store.begin(ForgeOperation.CLOSE, view)
            val close = view.question!!
            assertTrue(store.eligible(close))
            store.begin(ForgeOperation.COMMENT, view)
            assertNull(view.form)
            store.comments()
            flush()
            assertNull(view.question)
            store.confirm(close)
            assertTrue(calls("setPullRequestState").isEmpty())
        }
    }

    @Test
    fun lineSelectionAndPendingRequireTheDisplayedPatchAndDraft() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            store.foreground { true }
            store.begin(ForgeOperation.LINE, view)
            assertNull(view.form)
            assertFalse(store.canChoose(view))
            patchLines()
            val s = view.selection
            val diff = s.diff!!
            assertTrue(store.canChoose(view))
            for (bad in
                listOf(
                    view.copy(stale = true),
                    view.copy(leaving = true),
                    view.copy(busy = setOf(Part.DIFF)),
                    view.copy(errors = mapOf(Part.DIFF to SessionResult.Failure("No patch"))),
                    view.copy(selection = s.copy(diff = diff.copy(hidden = "binary"))),
                    view.copy(selection = s.copy(path = "src/a")),
                )) assertFalse(store.canChoose(bad))
            val first = Anchor("lib/a", "new", 10)
            for (invalid in
                listOf(
                    null,
                    first.copy(path = "src/a"),
                    first.copy(side = "old"),
                    first.copy(line = 11),
                )) assertNull(view.copy(anchor = invalid).lineAnchor("new", 11, true))
            assertEquals(
                Anchor("lib/a", "new", 11, 10),
                view.copy(anchor = first).lineAnchor("new", 11, true),
            )
            val limit = Int.MAX_VALUE.toLong()
            val high =
                diff.diff.copy(
                    hunks =
                        listOf(
                            Hunk(
                                1,
                                limit,
                                listOf(
                                    DiffLine(LineKind.ADDED, "a"),
                                    DiffLine(LineKind.ADDED, "b"),
                                ),
                            )
                        )
                )
            val boundary = view.copy(selection = s.copy(diff = diff.copy(diff = high)))
            assertEquals(Int.MAX_VALUE, boundary.lineAnchor("new", limit, false)!!.line)
            assertNull(boundary.lineAnchor("new", limit + 1, false))
            assertNull(boundary.lineAnchor("old", 1, false))
            store.choose(view.copy(), "new", 10)
            assertNull(view.anchor)
            store.begin(ForgeOperation.CLOSE, view)
            store.choose(view, "new", 10)
            assertNull(view.anchor)
            store.dismissQuestion()
            store.choose(view, "new", 10)
            val draft = form(ForgeOperation.LINE)
            store.choose(view, "old", 5)
            assertEquals(first, view.anchor)
            store.pend(draft)
            assertNull(store.work.pendingReview)
            store.update(draft, draft.copy(body = "Line"))
            val line = view.form!!
            store.pend(line.copy())
            assertNull(store.work.pendingReview)
            store.work.start(line)
            store.pend(line)
            store.cancelForm(true)
            assertSame(line, view.form)
            store.work.finish(line.place)
            store.work.cooling.value = setOf(fake)
            store.pend(line)
            assertSame(line, view.form)
            store.work.cooling.value = emptySet()
            store.work.discard(line)
            store.pend(line)
            assertNull(store.work.pendingReview)
            store.cancelForm()
            store.pend(form(ForgeOperation.COMMENT) { copy(body = "Conversation") })
            assertNull(store.work.pendingReview)
        }
    }

    @Test
    fun pendingLinesRejectAnotherReviewOrHeadAndRetireWithTheirMachine() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "old", 5)
            val line = form(ForgeOperation.LINE) { copy(body = "Line") }
            val work = store.work
            val key = FormKey(line.place, ForgeOperation.REVIEW)
            val review = ForgeForm(key, commit = line.commit)
            val pending = PendingLine(line.commit!!, ReviewLine(line.anchor!!, "First"))
            val other = key.copy(place = line.place.copy(item = "43"))
            assertNull(work.save(line.copy(lines = listOf(pending))))
            for ((bad, message) in
                listOf(
                    review.copy(key = other, lines = listOf(pending)) to "Return",
                    review.copy(sent = true) to "previous review",
                    review.copy(commit = "c".repeat(40)) to "Compare",
                    review.copy(lines = List(50) { pending }) to "50",
                )) {
                val saved = work.save(bad)!!
                store.pend(line)
                assertTrue(view.notice!!.contains(message))
                assertSame(line, view.form)
                assertSame(saved, work.drafts.value[bad.key])
                work.discard(saved)
            }
            work.save(review.copy(lines = List(49) { pending }))
            store.pend(line)
            assertEquals(50, work.pendingReview!!.lines.size)
            assertTrue(calls("lineComment").isEmpty())
            val project = line.place.copy(item = null)
            val different = project.copy(machine = FakeMachine(time.backgroundScope))
            work.mergeMethods[project] = "merge"
            work.mergeMethods[different] = "rebase"
            work.mergeMethods[project.copy(epoch = "expired")] = "squash"
            work.retire(fake)
            assertEquals(setOf(project, different), work.mergeMethods.keys)
            work.retire(fake, true)
            assertEquals(setOf(different), work.mergeMethods.keys)
            assertNull(work.pendingReview)
        }
    }

    @Test
    fun draftUpdatesRequireInspectedHeadAndExplicitAnchors() = runTest {
        for (action in
            listOf(
                ForgeOperation.LINE,
                ForgeOperation.REVIEW,
                ForgeOperation.MERGE,
                ForgeOperation.ENABLE,
            )) with(Fixture(this)) {
            if (action == ForgeOperation.MERGE)
                script.enqueue("pullRequest", script.mergeablePull())
            else
                pull {
                    put("state", "open")
                    put("mergeable", "behind")
                }
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "new", 10)
            val draft = form(action) { copy(body = "Old") }
            val next = "b".repeat(40)
            pull {
                put("state", "open")
                put("mergeable", "unknown")
                put("headCommit", next)
            }
            store.refresh()
            flush()
            fun rejected(value: ForgeForm) {
                store.update(draft, value)
                assertSame(draft, view.form)
            }
            rejected(draft.copy(commit = null))
            rejected(draft.copy(commit = "c".repeat(40)))
            store.work.cooling.value = setOf(fake)
            rejected(draft.copy(commit = next))
            store.work.cooling.value = emptySet()
            if (action == ForgeOperation.MERGE || action == ForgeOperation.ENABLE) {
                rejected(draft.copy(commit = next, method = "merge"))
                store.update(draft, draft.copy(commit = next))
                assertEquals(next, view.form!!.commit)
                return@with
            }
            rejected(draft.copy(commit = next))
            store.cancelForm()
            patchLines()
            store.choose(view, "old", 5)
            store.begin(action, view)
            val anchor = view.anchor!!
            if (action == ForgeOperation.LINE) {
                rejected(draft.copy(commit = next))
                rejected(draft.copy(anchor = null))
                rejected(draft.copy(anchor = anchor.copy(line = 6)))
                store.update(draft, draft.copy(anchor = anchor, commit = next))
                assertEquals(anchor, view.form!!.anchor)
            } else {
                val pending = PendingLine(next, ReviewLine(anchor, "Body"))
                rejected(draft.copy(lines = listOf(pending.copy(commit = draft.commit!!))))
                rejected(
                    draft.copy(
                        lines =
                            listOf(
                                pending.copy(line = ReviewLine(anchor.copy(side = "new"), "Body"))
                            )
                    )
                )
                store.work.start(draft)
                rejected(draft.copy(lines = listOf(pending)))
                store.work.finish(draft.place)
                store.update(draft, draft.copy(commit = next, lines = listOf(pending)))
                assertEquals(listOf(pending), view.form!!.lines)
            }
            assertEquals(next, view.form!!.commit)
            store.update(draft, draft.copy(body = "Stale"))
            assertEquals("Old", view.form!!.body)
        }
    }

    @Test
    fun leaveConfirmationRequiresTheSamePendingReviewAndVisit() = runTest {
        with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            patchLines()
            store.choose(view, "new", 10)
            store.pend(form(ForgeOperation.LINE) { copy(body = "Pending") })
            val review = store.work.pendingReview!!
            store.back()
            var left = 0
            fun ask() = store.leaving { left++ }
            ask()
            store.begin(ForgeOperation.COMMENT, view)
            assertNull(view.form)
            store.foreground(null)
            assertFalse(view.leaving)
            store.answerLeave(true)
            ask()
            store.work.start(review)
            store.answerLeave(true)
            store.work.finish(review.place)
            assertSame(review, store.work.pendingReview)
            ask()
            store.work.save(review.copy(body = "New"))
            store.answerLeave(true)
            assertEquals(0, left)
            ask()
            store.refresh()
            flush()
            store.answerLeave(true)
            assertEquals(0, left)
            fake.failNext("forge.pullRequest", "not_found", "#42 is an issue.")
            store.refresh()
            flush()
            store.switchKind()
            assertTrue(view.leaving)
            store.answerLeave(false)
            assertEquals(ForgeTab.PULLS, view.tab)
            ask()
            store.leaving { left += 10 }
            store.answerLeave(true)
            assertEquals(1, left)
            assertNull(store.work.pendingReview)
        }
    }

    @Test
    fun leaveQuestionOnlyAppliesToTheCurrentDestination() = runTest {
        for (tab in listOf(ForgeTab.ISSUES, ForgeTab.PULLS)) with(Fixture(this)) {
            open(tab, "42")
            val here = store.place()!!.copy(tab = ForgeTab.PULLS)
            val dest = here.destination
            val line = PendingLine("a".repeat(40), ReviewLine(Anchor("lib/a", "new", 10), "Line"))
            for (there in
                listOf(
                    here.copy(machine = FakeMachine(time.backgroundScope)),
                    here.copy(destination = dest.copy(project = "different")),
                    here.copy(item = "43"),
                    here.copy(
                        destination = dest.copy(repository = dest.repository.copy(name = "another"))
                    ),
                    here.copy(destination = dest.copy(login = "another")),
                    here,
                )) {
                val saved =
                    store.work.save(
                        ForgeForm(FormKey(there, ForgeOperation.REVIEW), lines = listOf(line))
                    )!!
                var left = false
                store.leaving { left = true }
                val ask = tab == ForgeTab.PULLS && there == here
                assertEquals(ask, view.leaving)
                assertEquals(!ask, left)
                store.answerLeave(false)
                assertSame(saved, store.work.pendingReview)
                store.work.discard(saved)
            }
        }
    }

    @Test
    fun lateReviewResultCannotAffectAReplacementDraft() = runTest {
        for (uncertain in listOf(false, true)) with(Fixture(this)) {
            open(ForgeTab.PULLS, "42")
            val gate = fake.hold("forge.review")
            if (uncertain)
                fake.failNext("forge.review", "forge_failed", "The change may have happened.")
            val first = form(ForgeOperation.REVIEW) { copy(body = "Same") }
            store.submit(first)
            flush()
            store.cancelForm()
            store.work.discard(first)
            val replacement = store.work.save(first.copy())!!
            gate.complete(Unit)
            flush()
            assertSame(replacement, store.work.drafts.value[first.key])
            assertNull(view.form)
            assertNull(view.notice)
        }
    }
}
