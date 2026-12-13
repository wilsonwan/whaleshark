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

private class Fixture(val time: TestScope, val id: String = "a/b") {
    val fake = FakeMachine(time.backgroundScope, listOf(FakeMachine.project(id)))
    val script = fake.forge
    val actions =
        SessionActions(
            fake,
            "test",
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
            assertEquals(200, view.detail!!.commentPage.items.size)
            assertEquals(count > 200, view.detail!!.commentPage.next != null)
            assertFalse(view.moreComments)
            store.expand("note_0")
            flush()
            assertFalse(view.expanded!!.cut)
            assertEquals(setOf("id", "target"), calls("comment").single().keys)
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
            repeat(2) { store.prepare { ready++ } }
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
                    "test",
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
}
