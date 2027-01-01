package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun emptyFileSearch() = buildJsonObject {
    putJsonArray("files") {}
    put("skipped", 0)
    put("complete", true)
}

class SessionFilesTest {
    private lateinit var machine: MachineSessions
    private lateinit var fake: FakeMachine
    private lateinit var files: SessionFiles

    private suspend fun TestScope.start() {
        fake = FakeMachine(backgroundScope)
        fake.connect()
        machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        machine.selected.value = "s"
        testScheduler.runCurrent()
        files = SessionFiles(machine, "s")
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
    }

    private fun queries(method: String) =
        fake.params("files.$method").map { it.getValue("query").jsonPrimitive.content }

    private fun reads() = fake.params("files.read")

    private fun listings() = fake.params("files.list")

    private fun entry(name: String) = files.listing!!.entries.single { it.name == name }

    @Test
    fun aLinkedBookKeepsItsItemAcrossPagesAndRejectsAnOlderConnection() = runTest {
        start()
        files.observe(false, machine.connection)
        fake.drop()
        fake.features = listOf(LINKED_FILE_READ)
        fake.connect()
        testScheduler.runCurrent()
        fake.answers("files.readLinked") { request ->
            if ("offset" !in request) fake.files.page("one\n", next = 4, size = 8)
            else fake.files.page("two\n", start = 4, size = 8)
        }
        val link = FilePlace("/reports/run.md", 2, "part-two")
        files = SessionFiles(machine, "s", link)
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        val book = files.book!!
        assertTrue(book.mark)
        assertEquals(2L, book.target)
        assertEquals(true, book.raw)
        assertEquals("one", book.line(0))
        assertEquals("two", book.line(1))
        val calls = fake.params("files.readLinked")
        assertEquals(2, calls.size)
        assertEquals(JsonPrimitive(4L), calls.last()["offset"])
        for (call in calls) {
            assertEquals(link.item, call.getValue("item").jsonPrimitive.content)
            assertEquals(link.path, call.getValue("path").jsonPrimitive.content)
        }
        val saved = FilesLeft(files = files.left).saved()
        assertEquals(link, FilesLeft.of(saved).files.file)
        fake.drop()
        files.observe(true, null)
        fake.features = emptyList()
        fake.connect()
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        assertNotNull(files.failure)
        assertEquals(2, fake.params("files.readLinked").size)
        assertTrue(reads().isEmpty())
    }

    @Test
    fun browserKeepsEightAncestorsAndOneOutstandingRefresh() = runTest {
        start()
        assertFalse("path" in listings().single())
        val gate = fake.hold("files.list")
        files.browse("", true)
        testScheduler.runCurrent()
        repeat(8) {
            files.browse("", true)
            testScheduler.runCurrent()
        }
        assertEquals(2, listings().size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(3, listings().size)
        val paths = (1..8).map { n -> List(n) { "sub" }.joinToString("/") }
        for (path in paths) {
            files.browse(path)
            testScheduler.runCurrent()
        }
        for (path in paths.reversed()) {
            files.browse(path)
            testScheduler.runCurrent()
        }
        assertEquals(11, listings().size)
        files.browse("")
        testScheduler.runCurrent()
        assertEquals(12, listings().size)
        files.enter(entry("many"))
        testScheduler.runCurrent()
        val many = files.listing!!
        assertEquals(5000, many.entries.size)
        assertEquals(
            "Showing 5000 of 6000 entries. Search to find others.",
            many.notes().single(),
        )
    }

    @Test
    fun linksUseTheirOwnFilePathOrTheReturnedFolderAndNeverSendBadJoins() = runTest {
        start()
        val root = files.listing!!
        assertEquals(listOf("docs", "many", "alias"), root.entries.take(3).map { it.name })
        assertTrue(entry("ignored").ignored == true)
        for (name in listOf("outside", "other", "pipe", "unavailable", "broken", "root")) files
            .enter(entry(name))
        testScheduler.runCurrent()
        assertEquals(1, listings().size)
        assertTrue(reads().isEmpty())
        files.enter(entry("alias"))
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("alias"), reads().single()["path"])
        files.back()
        files.enter(entry("folder"))
        testScheduler.runCurrent()
        assertEquals("docs", files.listing!!.path)
        files.browse("a".repeat(4092))
        testScheduler.runCurrent()
        files.enter(entry("note"))
        testScheduler.runCurrent()
        assertEquals("invalid_params", files.failure?.code)
        assertEquals(1, reads().size)
        files.enter(entry("sub"))
        testScheduler.runCurrent()
        assertEquals(4096, files.listing!!.path.length)
    }

    @Test
    fun searchReplacesPendingAndRunningWorkWithoutWaiting() = runTest {
        start()
        files.enter(entry("docs"))
        testScheduler.runCurrent()
        files.change("🐋")
        delay(500)
        assertTrue(queries("search").isEmpty())
        files.submit()
        testScheduler.runCurrent()
        assertEquals(listOf("🐋"), queries("search"))
        files.change("old")
        delay(399)
        files.change("old", case = true)
        delay(399)
        assertEquals(1, queries("search").size)
        val gate = fake.hold("files.search")
        fake.failNext("files.search", "git_busy", "obsolete")
        delay(1)
        testScheduler.runCurrent()
        assertEquals(2, queries("search").size)
        files.change("new")
        delay(400)
        testScheduler.runCurrent()
        assertEquals(listOf("🐋", "old", "new"), queries("search"))
        val params = fake.params("files.search").last()
        assertFalse("path" in params)
        assertEquals(JsonPrimitive(true), params["caseSensitive"])
        assertEquals(JsonPrimitive(false), params["regex"])
        val results = files.search!!
        assertEquals(
            listOf(
                "4 matching lines",
                "Not every match is shown. Narrow the search.",
                "Matching lines skipped because their paths or text are not UTF-8: 1",
            ),
            results.summary(),
        )
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertSame(results, files.search)
        assertNull(files.failure)
        files.change("cancel")
        files.change("")
        delay(500)
        assertNull(files.search)
        assertEquals(3, queries("search").size)
        files.change("[", pattern = true)
        fake.failNext("files.search", "invalid_params", "bad")
        files.submit()
        delay(150)
        testScheduler.runCurrent()
        assertEquals("The regular expression is not valid.", files.message(files.failure!!))
        fake.failNext("files.search", "superseded", "old")
        files.retry()
        delay(150)
        testScheduler.runCurrent()
        assertNull(files.failure)
        assertFalse(files.loading)
    }

    @Test
    fun namesStartAtLeast150msApartAndTheOldOnesStayUntilTheNewestAreKnown() = runTest {
        start()
        fake.foundFiles = fileReply("old")
        val gate = fake.hold("files.find")
        files.change("old")
        delay(149)
        testScheduler.runCurrent()
        assertTrue(queries("find").isEmpty())
        delay(1)
        testScheduler.runCurrent()
        files.change("ne")
        delay(150)
        files.change("new")
        delay(150)
        testScheduler.runCurrent()
        assertEquals(listOf("old"), queries("find"))
        fake.foundFiles = fileReply("new", "best", complete = false)
        val latest = fake.hold("files.find")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(files.found)
        latest.complete(Unit)
        testScheduler.runCurrent()
        val found = FoundFiles(listOf("new", "best"), false)
        assertEquals(found, files.found)
        files.change("skip")
        delay(149)
        testScheduler.runCurrent()
        assertEquals(found, files.found)
        files.change("🐋".repeat(201))
        delay(150)
        testScheduler.runCurrent()
        assertNull(files.found)
        files.change("🐋".repeat(200))
        delay(150)
        testScheduler.runCurrent()
        assertEquals(listOf("old", "new", "🐋".repeat(200)), queries("find"))
        files.change("hidden")
        assertTrue(files.back())
        delay(500)
        assertEquals(3, queries("find").size)
        assertFalse(files.searching)
        assertNull(files.found)
        assertFalse(files.back())
    }

    @Test
    fun namesAreShownWhileTheWordsAreStillSearched() = runTest {
        start()
        fake.foundFiles = fileReply("alias")
        val gate = fake.hold("files.search")
        files.change("alias")
        delay(400)
        testScheduler.runCurrent()
        assertEquals(listOf("alias"), files.found?.paths)
        assertNull(files.search)
        assertTrue(files.loading)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNotNull(files.search)
        assertFalse(files.loading)
    }

    @Test
    fun returningFromAMatchResumesOnlyTheUnfinishedFilenameSearch() = runTest {
        start()
        fake.foundFiles = fileReply("retry.kt")
        files.change("retry")
        delay(401)
        val gate = fake.hold("files.find")
        fake.foundFiles = fileReply("send.kt")
        files.change("send")
        delay(401)
        assertEquals(listOf("retry", "send"), queries("find"))
        assertEquals(listOf("retry.kt"), files.found?.paths)
        val hit = files.search!!.files.single()
        files.open(hit.path, hit.lines.single().line)
        testScheduler.runCurrent()
        assertNotNull(files.book)
        assertTrue(files.back())
        gate.complete(Unit)
        delay(401)
        assertEquals(listOf("send.kt"), files.found?.paths)
        assertEquals(listOf("retry", "send", "send"), queries("find"))
        assertEquals(listOf("retry", "send"), queries("search"))
    }

    @Test
    fun unsupportedNameSearchNeedsAContentResultToFallBackOn() = runTest {
        start()
        fake.failNext("files.find", "unknown_method", "Unsupported")
        files.change("s")
        delay(400)
        testScheduler.runCurrent()
        assertTrue(queries("search").isEmpty())
        assertEquals("unknown_method", files.failure?.code)

        fake.failNext("files.find", "unknown_method", "Unsupported")
        files.retry()
        testScheduler.runCurrent()
        assertEquals(listOf("s"), queries("search"))
        assertNotNull(files.search)
        assertNull(files.failure)
        assertFalse(files.namesFailed)
    }

    @Test
    fun wordsAreShownWhenTheNamesFail() = runTest {
        start()
        fake.failNext("files.find", "files_busy", "Busy")
        files.change("second")
        delay(400)
        testScheduler.runCurrent()
        assertEquals("docs/note", files.search!!.files.single().path)
        assertNull(files.found)
        assertNull(files.failure)
        assertTrue(files.namesFailed)

        fake.files.search = { emptyFileSearch() }
        fake.failNext("files.find", "files_busy", "Busy")
        files.change("settings.json")
        delay(400)
        testScheduler.runCurrent()
        val empty = files.search!!
        assertTrue(empty.summary().isEmpty())
        assertTrue(files.namesFailed)

        fake.foundFiles = fileReply("settings.json")
        files.retry()
        testScheduler.runCurrent()
        assertEquals(listOf("settings.json"), files.found?.paths)
        assertFalse(files.namesFailed)
        assertSame(empty, files.search)
        assertEquals(listOf("second", "settings.json"), queries("search"))
    }

    @Test
    fun returningResumesOnlyTheUnfinishedNameSearch() = runTest {
        start()
        val gate = fake.hold("files.find")
        files.change("note")
        delay(400)
        testScheduler.runCurrent()
        val words = files.search!!
        files.observe(false, machine.connection)
        fake.foundFiles = fileReply("note")
        gate.complete(Unit)
        testScheduler.runCurrent()
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        assertEquals(listOf("note"), files.found?.paths)
        assertSame(words, files.search)
        assertEquals(listOf("note"), queries("search"))
    }

    @Test
    fun readRetryVersionProbeAndLateFailure() = runTest {
        start()
        files.open("alias")
        testScheduler.runCurrent()
        val b = files.book!!
        val gate = fake.hold("files.read")
        fake.failNext("files.read", "permission_denied", "Denied")
        repeat(4) {
            files.nextPage()
            testScheduler.runCurrent()
        }
        assertEquals(2, reads().size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("Denied", files.failure?.message)
        assertEquals("se", b.line(1))
        files.observe(false, machine.connection)
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("v"), reads().last()["known"])
        assertEquals(JsonPrimitive(0L), reads().last()["offset"])
        assertEquals(9L, b.next)
        files.nextPage()
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(9L), reads().last()["offset"])
        assertFalse("known" in reads().last())
        assertEquals("second", b.line(1))
        files.back()
        val stale = fake.hold("files.read")
        fake.failNext("files.read", "files_busy", "late")
        files.open("changes")
        testScheduler.runCurrent()
        files.back()
        files.open("changes")
        testScheduler.runCurrent()
        stale.complete(Unit)
        testScheduler.runCurrent()
        assertNull(files.failure)
        files.nextPage()
        testScheduler.runCurrent()
        assertTrue(files.book!!.changed)
        assertEquals("se", files.book!!.line(1))
    }

    @Test
    fun refreshMovesTheHighlightedMatchAndUpdatesNames() = runTest {
        start()
        fake.foundFiles = fileReply("second")
        files.change("sec", pattern = true, case = true)
        files.submit()
        testScheduler.runCurrent()
        assertEquals(2L, files.search!!.files.single().lines.single().line)

        fake.files.search = { fake.files.matches(line = 4) }
        fake.files.read = { fake.files.page("a\nb\nc\nsecond\n") }
        fake.foundFiles = fileReply("section")
        files.refresh()
        delay(150)
        testScheduler.runCurrent()
        val hit = files.search!!.files.single()
        assertEquals(4L, hit.lines.single().line)
        assertEquals(FoundFiles(listOf("section"), true), files.found)
        val finds = fake.params("files.find")
        assertFalse("refresh" in finds.first())
        assertEquals(JsonPrimitive(true), finds.last()["refresh"])
        val searches = fake.params("files.search")
        assertEquals(searches.first(), searches.last())
        files.open(hit.path, hit.lines.single().line)
        testScheduler.runCurrent()
        val book = files.book!!
        assertTrue(book.mark)
        assertEquals(4L, book.target)
        assertEquals(book.target, book.jump)
        assertEquals("second", book.line(3))
    }

    @Test
    fun editingBeforeTheRefreshRunsStillRequestsFreshNames() = runTest {
        start()
        files.change("sec")
        delay(401)
        files.refresh()
        delay(50)
        files.change("seco")
        delay(401)
        assertEquals(listOf("sec", "seco"), queries("find"))
        assertEquals(JsonPrimitive(true), fake.params("files.find").last()["refresh"])
    }

    @Test
    fun refreshWaitsForTheRunningSearchAndRepeatsItOnce() = runTest {
        start()
        val gate = fake.hold("files.search")
        files.change("sec")
        delay(401)
        files.refresh()
        files.refresh()
        delay(500)
        assertEquals(listOf("sec"), queries("search"))
        fake.files.search = { emptyFileSearch() }
        gate.complete(Unit)
        delay(501)
        assertEquals(listOf("sec", "sec"), queries("search"))
        assertEquals(listOf("sec", "sec"), queries("find"))
        assertEquals(JsonPrimitive(true), fake.params("files.find").last()["refresh"])
        assertTrue(files.search!!.files.isEmpty())
    }

    @Test
    fun refreshKeepsASingleCharacterNameOnlyUntilSubmitted() = runTest {
        start()
        files.change("s")
        delay(401)
        files.refresh()
        delay(401)
        assertEquals(listOf("s", "s"), queries("find"))
        assertTrue(queries("search").isEmpty())

        files.submit()
        testScheduler.runCurrent()
        files.open("docs/note")
        testScheduler.runCurrent()
        assertNotNull(files.book)
        fake.files.search = { emptyFileSearch() }
        files.refresh()
        delay(401)
        assertTrue(files.back())
        delay(401)
        assertEquals(listOf("s", "s"), queries("search"))
        assertEquals(JsonPrimitive(true), fake.params("files.find").last()["refresh"])
        assertTrue(files.search!!.files.isEmpty())
    }

    @Test
    fun searchJumpAndAllCallsStayInTheSession() = runTest {
        start()
        files.change("second")
        files.submit()
        testScheduler.runCurrent()
        val hit = files.search!!.files.single()
        fake.files.read = { p ->
            val n = p["offset"]?.jsonPrimitive?.long ?: 0L
            fake.files.page("row\n", n, n + 4)
        }
        files.open(hit.path, hit.lines.single().line)
        testScheduler.runCurrent()
        assertEquals(2, reads().size)
        assertEquals(2, files.book!!.lines)
        assertTrue(files.book!!.mark)
        val calls = fake.calls.filter { it.method.startsWith("files.") }
        assertEquals(
            setOf("files.list", "files.read", "files.search", "files.find"),
            calls.map { it.method }.toSet(),
        )
        for (call in calls) {
            val p = call.params.jsonObject
            assertEquals(buildJsonObject { put("session", "s") }, p["target"])
            p["path"]?.let { assertTrue(validFilePath(it.jsonPrimitive.content)) }
        }
    }

    @Test
    fun disconnectedAndObsoleteViewsCannotPublishOrStartWork() = runTest {
        start()
        files.open("alias")
        testScheduler.runCurrent()
        val page = fake.hold("files.read")
        files.nextPage()
        testScheduler.runCurrent()
        val old = machine.connection!!
        fake.drop()
        files.observe(true, null)
        page.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("se", files.book!!.line(1))
        assertNotNull(files.failure)
        val count = fake.calls.size
        files.retry()
        assertTrue(machine.actions.listing(old, "s", "") is SessionResult.Failure)
        assertTrue(machine.actions.read(old, "s", "x", null, null) is SessionResult.Failure)
        assertTrue(machine.actions.search(old, "s", "", "a", false, false) is SessionResult.Failure)
        assertEquals(count, fake.calls.size)
        fake.connect()
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        val later = fake.hold("files.read")
        files.nextPage()
        testScheduler.runCurrent()
        machine.selected.value = "other"
        later.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("se", files.book!!.line(1))
        machine.selected.value = "s"
        fake.restart()
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        assertEquals("se", files.book!!.line(1))
    }

    @Test
    fun rootRefusalsAndWorktreesStayBoundedAndRetryable() = runTest {
        start()
        for (code in
            listOf(
                "not_found",
                "not_a_folder",
                "outside_folder",
                "permission_denied",
                "not_a_file",
                "invalid_params",
                "files_busy",
                "worktree_missing",
                "worktree_removed",
                "timed_out",
            )) {
            fake.failNext("files.list", code, "x".repeat(301))
            files.browse("", true)
            testScheduler.runCurrent()
            val failure = files.failure!!
            assertEquals(code, failure.code)
            assertEquals(code == "not_found", files.folderGone)
            assertEquals(
                if (code == "not_found") "This session's folder no longer exists."
                else "x".repeat(300),
                files.message(failure),
            )
            assertNull(files.book)
        }
        files.retry()
        testScheduler.runCurrent()
        assertNull(files.failure)
    }

    @Test
    fun aForegroundCheckWaitsForThePreviousPageAndDropsItsReply() = runTest {
        start()
        files.open("alias")
        testScheduler.runCurrent()
        val gate = fake.hold("files.read")
        files.nextPage()
        testScheduler.runCurrent()
        files.observe(false, machine.connection)
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        assertEquals(2, reads().size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("v"), reads().last()["known"])
        assertEquals("se", files.book!!.line(1))
        assertEquals(9L, files.book!!.next)
    }

    @Test
    fun aLineBeyondTheCapStopsAfterFourPages() = runTest {
        start()
        val text = "x".repeat(1048576)
        fake.files.read = { p ->
            val offset = p["offset"]?.jsonPrimitive?.long ?: 0L
            fake.files.page(text, offset, offset + 1048576, size = 5242880)
        }
        files.open("long", 2)
        testScheduler.runCurrent()
        assertEquals(4, reads().size)
        assertTrue(files.book!!.beyond)
        assertTrue(files.book!!.clipped)
        assertNull(files.book!!.next)
    }

    private val beginning = 4L * 1048576

    /** Opens a log of 5 MB in two parts beyond its beginning, whose lines have four bytes. */
    private suspend fun TestScope.openLog(line: Long? = null) {
        start()
        val row = "row\n"
        fake.files.read = { p ->
            val offset = p["offset"]?.jsonPrimitive?.long ?: 0L
            val size = 5L * 1048576
            if ("known" in p) fake.files.page(null, kind = "unchanged", size = size)
            else {
                val end = offset + if (offset < beginning) 1048576 else 524288
                val text = row.repeat((end - offset).toInt() / 4)
                fake.files.page(text, offset, end.takeIf { it < size }, size = size)
            }
        }
        files.open("build.log", line)
        testScheduler.runCurrent()
        while (files.book!!.next != null) {
            files.nextPage()
            testScheduler.runCurrent()
        }
        assertEquals(4, reads().size)
    }

    private fun offsets() = reads().drop(4).map { it.getValue("offset").jsonPrimitive.long }

    @Test
    fun loadingReadsToTheEndAndCanBeStopped() = runTest {
        openLog()
        val book = files.book!!
        val gate = fake.hold("files.read")
        files.load()
        testScheduler.runCurrent()
        assertEquals(Rest.LOADING, book.rest)
        files.nextPage()
        files.load()
        testScheduler.runCurrent()
        assertEquals(listOf(beginning), offsets())
        files.stop()
        assertEquals(Rest.STOPPED, book.rest)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(beginning, book.held)
        files.load()
        testScheduler.runCurrent()
        assertEquals(listOf(beginning, beginning, beginning + 524288), offsets())
        assertEquals(Rest.LOADED, book.rest)
        assertEquals(5 * 1048576 / 4, book.lines)
        assertFalse(files.loading)
    }

    @Test
    fun aCheckNeitherEndsTheLoadingNorFailsIt() = runTest {
        openLog()
        val gate = fake.hold("files.read")
        files.load()
        testScheduler.runCurrent()
        files.refresh()
        testScheduler.runCurrent()
        fake.failNext("files.read", "files_busy", "Busy")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(reads().any { "known" in it })
        if (files.failure != null) files.retry()
        testScheduler.runCurrent()
        assertEquals(Rest.LOADED, files.book!!.rest)
        assertEquals(5 * 1048576 / 4, files.book!!.lines)
        assertNull(files.failure)
    }

    @Test
    fun aFailedLoadingGoesOnWithTryAgainAndAChangedFileOnlyWithReload() = runTest {
        openLog()
        val book = files.book!!
        fake.failNext("files.read", "files_busy", "Busy")
        files.load()
        testScheduler.runCurrent()
        assertEquals("Busy", files.failure?.message)
        assertTrue(files.failsHere)
        assertEquals(Rest.FAILED, book.rest)
        val read = fake.files.read
        fake.files.read = { p ->
            val end = p.getValue("offset").jsonPrimitive.long + 4
            if (end == beginning + 4) fake.files.page("more", beginning, end, size = 5L * 1048576)
            else fake.files.page("new", end - 4, version = "w")
        }
        files.retry()
        testScheduler.runCurrent()
        assertTrue(book.changed)
        assertNull(files.failure)
        assertEquals(beginning + 4, book.held)
        assertEquals("more", book.line(book.lines - 1))
        files.load()
        testScheduler.runCurrent()
        assertEquals(listOf(beginning, beginning, beginning + 4), offsets())
        fake.files.read = read
        files.line = { 1_048_577L }
        files.reload()
        testScheduler.runCurrent()
        assertNull(files.book!!.jump)
        assertEquals(Rest.UNTOUCHED, files.book!!.rest)
    }

    @Test
    fun leavingAndLosingTheConnectionStopTheLoadingForGood() = runTest {
        openLog()
        val book = files.book!!
        for (leave in
            listOf<suspend () -> Unit>(
                {
                    files.observe(false, machine.connection)
                    testScheduler.runCurrent()
                },
                {
                    fake.drop()
                    testScheduler.runCurrent()
                    files.observe(true, null)
                    files.load()
                    fake.connect()
                    testScheduler.runCurrent()
                },
            )) {
            val gate = fake.hold("files.read")
            files.load()
            testScheduler.runCurrent()
            assertEquals(Rest.LOADING, book.rest)
            leave()
            assertEquals(Rest.STOPPED, book.rest)
            files.observe(true, machine.connection)
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(Rest.STOPPED, book.rest)
            assertEquals(beginning, book.held)
            assertTrue("known" in reads().last())
        }
        assertNull(files.failure)
        files.load()
        testScheduler.runCurrent()
        assertEquals(Rest.LOADED, book.rest)
        files.back()
        assertNull(files.book)
    }

    @Test
    fun theWantedLineIsJumpedToUnlessThePersonScrolled() = runTest {
        for (scrolls in listOf(false, true)) {
            openLog(1_200_000)
            val book = files.book!!
            assertTrue(book.beyond)
            book.scrolled()
            assertEquals(1_200_000L, book.jump)
            val gate = fake.hold("files.read")
            files.load()
            testScheduler.runCurrent()
            if (scrolls) book.scrolled()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertFalse(book.beyond)
            assertEquals(if (scrolls) null else 1_200_000L, book.jump)
        }
    }

    @Test
    fun onlyOneFileOfAComputerIsHeldBeyondItsBeginning() = runTest {
        openLog()
        files.load()
        testScheduler.runCurrent()
        val first = files.book!!
        assertEquals(Rest.LOADED, first.rest)
        files = SessionFiles(machine, "s")
        files.observe(true, machine.connection)
        files.open("other.log")
        testScheduler.runCurrent()
        while (files.book!!.next != null) {
            files.nextPage()
            testScheduler.runCurrent()
        }
        assertEquals(Rest.LOADED, first.rest)
        files.load()
        testScheduler.runCurrent()
        assertEquals(Rest.LOADED, files.book!!.rest)
        assertEquals(Rest.UNTOUCHED, first.rest)
        assertEquals(beginning, first.held)
        assertEquals(beginning.toInt() / 4, first.lines)
    }

    @Test
    fun hidingBeforeTheSessionWorkerRunsPreventsTheCall() = runTest {
        fake = FakeMachine(backgroundScope)
        fake.connect()
        val worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                worker,
                clock = testScheduler.timeSource,
            )
        machine.selected.value = "s"
        testScheduler.runCurrent()
        files = SessionFiles(machine, "s")
        worker.paused = true
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        files.observe(false, machine.connection)
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(listings().isEmpty())
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        worker.paused = true
        files.enter(entry("alias"))
        testScheduler.runCurrent()
        files.observe(false, machine.connection)
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(reads().isEmpty())
    }

    private fun TestScope.reopen() {
        files.observe(false, machine.connection)
        files = SessionFiles(machine, "s")
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
    }

    @Test
    fun reopeningWaitsForALiveListing() = runTest {
        start()
        val gate = fake.hold("files.list")
        files.browse("", true)
        testScheduler.runCurrent()
        reopen()
        assertEquals(2, listings().size)
        assertNull(files.listing)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(3, listings().size)
        assertNotNull(files.listing)
    }

    @Test
    fun reopeningFindKeepsTheOutstandingCallAndStartInterval() = runTest {
        start()
        val gate = fake.hold("files.find")
        files.change("a")
        delay(150)
        testScheduler.runCurrent()
        reopen()
        files.change("a")
        testScheduler.runCurrent()
        assertEquals(1, queries("find").size)
        delay(150)
        testScheduler.runCurrent()
        assertEquals(1, queries("find").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, queries("find").size)
        reopen()
        files.change("a")
        delay(149)
        testScheduler.runCurrent()
        assertEquals(2, queries("find").size)
        delay(1)
        testScheduler.runCurrent()
        assertEquals(3, queries("find").size)
    }

    @Test
    fun refusedFolderKeepsTheSearchRoot() = runTest {
        start()
        val root = files.listing
        fake.failNext("files.list", "outside_folder", "Outside")
        files.enter(entry("docs"))
        testScheduler.runCurrent()
        assertEquals("Outside", files.message(files.failure!!))
        assertEquals("", files.path)
        assertSame(root, files.listing)
        files.change("x")
        files.submit()
        testScheduler.runCurrent()
        assertFalse("path" in fake.params("files.search").single())
        files.back()
        fake.failNext("files.list", "not_found", "Missing child")
        files.enter(entry("docs"))
        testScheduler.runCurrent()
        assertEquals("Missing child", files.message(files.failure!!))
        files.retry()
        testScheduler.runCurrent()
        assertEquals("docs", files.path)
    }

    @Test
    fun anotherFailedOpenResumesTheInterruptedRefresh() = runTest {
        start()
        files.change("sec")
        files.submit()
        testScheduler.runCurrent()
        val read = fake.hold("files.read")
        fake.failNext("files.read", "not_found", "Gone")
        files.open("second")
        testScheduler.runCurrent()
        files.refresh()
        val search = fake.hold("files.search")
        read.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("not_found", files.failure?.code)
        assertTrue(files.loading)
        fake.foundFiles = fileReply("section")
        fake.files.search = { fake.files.matches(line = 4) }
        fake.failNext("files.read", "not_found", "Still gone")
        files.retry()
        testScheduler.runCurrent()
        search.complete(Unit)
        delay(151)
        assertEquals("Still gone", files.failure?.message)
        assertEquals(listOf("section"), files.found?.paths)
        assertEquals(4L, files.search!!.files.single().lines.single().line)
        assertEquals(JsonPrimitive(true), fake.params("files.find").last()["refresh"])
    }

    @Test
    fun returningResumesRefreshWithoutRetryingTheFailedFile() = runTest {
        start()
        files.change("sec")
        delay(401)
        fake.failNext("files.read", "not_found", "Gone")
        files.open("second")
        testScheduler.runCurrent()
        files.refresh()
        delay(50)
        files.observe(false, machine.connection)
        files.observe(true, machine.connection)
        delay(401)
        assertNotNull(files.search)
        assertEquals(JsonPrimitive(true), fake.params("files.find").last()["refresh"])
        assertEquals("Gone", files.failure?.message)
        assertEquals(1, reads().size)
    }

    @Test fun refreshAfterFailedOpenKeepsFileRetry() = runTest { refreshFailedOpen(false) }

    @Test fun refreshDuringFailedOpenKeepsFileRetry() = runTest { refreshFailedOpen(true) }

    private suspend fun TestScope.refreshFailedOpen(refreshBeforeFailure: Boolean) {
        start()
        fake.foundFiles = fileReply("second", "section")
        files.change("sec")
        files.submit()
        testScheduler.runCurrent()
        val gate = fake.hold("files.read")
        fake.failNext("files.read", "not_found", "Gone")
        val hit = files.search!!.files.single()
        files.open(hit.path, hit.lines.single().line)
        testScheduler.runCurrent()
        fake.foundFiles = fileReply("section")
        fake.files.search = { fake.files.matches(line = 4) }
        if (refreshBeforeFailure) files.refresh()
        gate.complete(Unit)
        testScheduler.runCurrent()
        if (!refreshBeforeFailure) files.refresh()
        delay(151)
        assertEquals(listOf("section"), files.found?.paths)
        assertEquals(4L, files.search!!.files.single().lines.single().line)
        assertEquals("not_found", files.failure?.code)
        files.retry()
        testScheduler.runCurrent()
        assertEquals(hit.path, files.book!!.path)
        assertNull(files.book!!.target)
        assertFalse(files.book!!.mark)
        assertNull(files.failure)
    }

    @Test
    fun refusedFilesKeepTheListingAndResultsUntilRetrySucceeds() = runTest {
        start()
        val root = files.listing
        for (code in listOf("not_a_file", "outside_folder")) {
            fake.failNext("files.read", code, "Refused")
            files.enter(entry("alias"))
            testScheduler.runCurrent()
            assertNull(files.book)
            assertSame(root, files.listing)
            assertEquals(code, files.failure?.code)
        }
        fake.foundFiles = fileReply("alias")
        files.change("alias")
        delay(150)
        testScheduler.runCurrent()
        val found = files.found!!
        fake.failNext("files.read", "worktree_missing", "Missing")
        files.open(found.paths.single())
        testScheduler.runCurrent()
        assertNull(files.book)
        assertSame(found, files.found)
        assertTrue(files.searching)
        files.retry()
        testScheduler.runCurrent()
        assertEquals("alias", files.book!!.path)
        files.back()
        assertSame(found, files.found)
    }

    @Test
    fun overlongRetryChecksTheSameChild() = runTest {
        start()
        files.browse("a".repeat(4092))
        testScheduler.runCurrent()
        files.enter(entry("note"))
        files.retry()
        testScheduler.runCurrent()
        assertEquals("invalid_params", files.failure?.code)
        assertEquals(2, listings().size)
        assertTrue(reads().isEmpty())
    }

    @Test
    fun twoPointsStartAfterExactlyFourHundredMilliseconds() = runTest {
        start()
        files.change("x🐋")
        delay(399)
        testScheduler.runCurrent()
        assertTrue(queries("search").isEmpty())
        delay(1)
        testScheduler.runCurrent()
        assertEquals(listOf("x🐋"), queries("search"))
    }

    @Test
    fun hiddenAndPreviousEpochViewsCannotRequestListings() = runTest {
        start()
        files.observe(false, machine.connection)
        files.browse("docs")
        testScheduler.runCurrent()
        assertEquals(1, listings().size)
        fake.restart()
        testScheduler.runCurrent()
        files.observe(true, machine.connection)
        testScheduler.runCurrent()
        assertEquals(1, listings().size)
    }

    @Test
    fun mismatchedListingLeavesTheCurrentFolderInPlace() = runTest {
        start()
        val root = files.listing
        fake.files.list = { fake.files.listing("other") }
        files.enter(entry("docs"))
        testScheduler.runCurrent()
        assertEquals("The server returned a different folder.", files.failure?.message)
        assertSame(root, files.listing)
        assertEquals("", files.path)
    }
}
