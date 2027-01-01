package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LinkBooksTest {
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private val book
        get() = machine.links.book("s")

    private suspend fun TestScope.start(linked: ScriptedLinks? = ScriptedLinks.checkout()) {
        fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        linked?.let { fake.sessionLinks(it) }
        fake.connect()
        machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        runCurrent()
    }

    @Test
    fun aLateAnswerCannotReplaceANewerSelectionOrReopenAClosedSession() = runTest {
        start(null)
        val links = machine.links
        val url = "https://github.com/acme/shop-web/pull/"
        for (replace in listOf(true, false)) {
            assertTrue(links.follow("s", url + "41"))
            val first = checkNotNull(links.resolving)
            launch(start = CoroutineStart.UNDISPATCHED) { links.resolve(first) }
            if (replace) assertTrue(links.follow("s", url + "42")) else links.close()
            runCurrent()
            assertNull(links.chosen)
            assertNull(links.browsing)
            if (replace) assertEquals(42, links.resolving?.number) else assertNull(links.resolving)
        }
    }

    private fun LinkBook.numbers() = links?.let { all ->
        (all.pulls + all.issues).map { it.number }
    }

    private fun LinkBook.find(number: Int): SessionLink =
        checkNotNull(links).let { it.pulls + it.issues }.single { it.number == number }

    private fun LinkBook.pullLink(number: Int) = find(number) as PullLink

    @Test
    fun linksAreReadOnlyWhileShownAndAgainAfterEachChange() = runTest {
        start()
        val book = book
        fake.linksChanged()
        runCurrent()
        assertNull(book.links)
        assertTrue(fake.params("links.list").isEmpty())
        val hide = book.show()
        runCurrent()
        assertEquals(listOf(216, 215, 213, 206, 203), book.numbers())
        assertEquals(1, fake.params("links.list").size)
        val linked = fake.links.getValue("s")
        linked.change(pulls = linked.pulls + ScriptedLinks.pull(220))
        fake.linksChanged()
        runCurrent()
        assertEquals(listOf(216, 215, 213, 220, 206, 203), book.numbers())
        hide()
        fake.linksChanged()
        runCurrent()
        assertEquals(2, fake.params("links.list").size)
    }

    @Test
    fun aChangeWhileReadingIsReadOnceMore() = runTest {
        start()
        val gate = fake.hold("links.list")
        book.show()
        runCurrent()
        repeat(3) { fake.linksChanged() }
        runCurrent()
        assertEquals(1, fake.params("links.list").size)
        gate.complete(Unit)
        runCurrent()
        assertEquals(2, fake.params("links.list").size)
    }

    @Test
    fun anOlderServerIsNotAsked() = runTest {
        start(linked = null)
        assertFalse(machine.links.supported)
        book.show()
        book.refresh(true)
        runCurrent()
        assertTrue(fake.calls.none { it.method.startsWith("links.") })
        assertNull(book.links)
    }

    @Test
    fun aNewConnectionReadsAgainAndAFailureKeepsTheLinks() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        fake.drop()
        runCurrent()
        assertEquals(5, book.numbers()?.size)
        fake.failNext("links.list", "internal", "The store is busy.")
        fake.connect()
        runCurrent()
        assertEquals("The store is busy.", book.failure)
        assertEquals(5, book.numbers()?.size)
        book.readAgain()
        runCurrent()
        assertNull(book.failure)
    }

    @Test
    fun oneLinkThatCannotBeReadSaysSoAndTheOthersStay() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        val linked = fake.links.getValue("s")
        linked.problems = listOf(linked.problem(linked.pulls[1]))
        book.refresh(force = true)
        assertTrue(book.refreshing)
        runCurrent()
        assertFalse(book.refreshing)
        assertEquals(JsonPrimitive(true), fake.params("links.refresh").single()["force"])
        assertEquals("GitHub did not answer.", book.problem(book.find(215).key)?.message)
        assertNull(book.problem(book.find(216).key))
        assertEquals(5, book.numbers()?.size)
        linked.problems = emptyList()
        book.refresh(force = false)
        runCurrent()
        assertNull(book.problem(book.find(215).key))
    }

    @Test
    fun unlinkHidesTheRowAtOnceAndUndoLinksItAgain() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        val gate = fake.hold("links.remove")
        val link = book.find(215)
        book.unlink(link)
        assertEquals(listOf(216, 213, 206, 203), book.numbers())
        assertEquals(link, book.undoable)
        runCurrent()
        fake.linksChanged()
        runCurrent()
        assertEquals(listOf(216, 213, 206, 203), book.numbers())
        book.undo()
        runCurrent()
        assertTrue(fake.params("links.add").isEmpty())
        gate.complete(Unit)
        runCurrent()
        val again = fake.params("links.add").single()
        assertEquals(JsonPrimitive(215), again["number"])
        assertEquals(ScriptedLinks.repository, again["repository"])
        assertTrue(215 in checkNotNull(book.numbers()))
        assertNull(book.undoable)
    }

    @Test
    fun undoWatchesAgainOnlyWhatWasWatched() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        book.unlink(book.find(215))
        runCurrent()
        book.undo()
        runCurrent()
        assertNull(book.pullLink(215).watch)
        assertTrue(fake.params("pullRequests.watch").isEmpty())
        book.unlink(book.find(216))
        runCurrent()
        val gate = fake.hold("links.add")
        book.undo()
        runCurrent()
        assertTrue(fake.params("pullRequests.watch").isEmpty())
        gate.complete(Unit)
        runCurrent()
        val again = fake.params("pullRequests.watch").single()
        assertEquals(JsonPrimitive(216), again["number"])
        assertEquals(JsonPrimitive(true), again["on"])
        assertTrue(book.pullLink(216).watch?.on == true)
        assertNull(book.notice)
    }

    @Test
    fun undoSaysWhenOnlyTheWatchFails() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        book.unlink(book.find(216))
        runCurrent()
        fake.failNext("pullRequests.watch", "internal", "The store is busy.")
        book.undo()
        runCurrent()
        assertNull(book.pullLink(216).watch)
        assertEquals("Could not change whether you watch #216. The store is busy.", book.notice)
    }

    @Test
    fun undoWatchesNothingWhenItCannotLinkAgain() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        book.unlink(book.find(216))
        runCurrent()
        fake.failNext("links.add", "internal", "The store is busy.")
        book.undo()
        runCurrent()
        assertTrue(fake.params("pullRequests.watch").isEmpty())
        assertEquals("Could not link #216 again. The store is busy.", book.notice)
    }

    @Test
    fun aRefusedUnlinkBringsTheRowBack() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        fake.failNext("links.remove", "internal", "The store is busy.")
        book.unlink(book.find(206))
        runCurrent()
        assertTrue(206 in checkNotNull(book.numbers()))
        assertEquals("Could not unlink #206. The store is busy.", book.notice)
        assertNull(book.undoable)
    }

    @Test
    fun twoUnlinksAtOnceBothStayAway() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        val first = fake.hold("links.remove")
        val second = fake.hold("links.remove")
        book.unlink(book.find(215))
        book.unlink(book.find(213))
        runCurrent()
        second.complete(Unit)
        runCurrent()
        assertEquals(listOf(216, 206, 203), book.numbers())
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf(216, 206, 203), book.numbers())
        assertEquals(213, book.undoable?.number)
    }

    @Test
    fun anAddressOrANumberIsLinkedAndARefusalSaysWhy() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        val added = mutableListOf<Int?>()
        book.add("the checkout") { added += it?.number }
        assertEquals(
            "Enter a number, or the address of a pull request or an issue.",
            book.addFailure,
        )
        book.add(" https://github.com/acme/shop-web/pull/230 ") { added += it?.number }
        assertTrue(book.adding)
        assertNull(book.addFailure)
        runCurrent()
        assertFalse(book.adding)
        assertEquals(listOf<Int?>(230), added)
        assertTrue(230 in checkNotNull(book.numbers()))
        fake.failNext("links.add", "not_found", "There is no #999 in acme/shop-web.")
        book.add("#999") { added += it?.number }
        runCurrent()
        assertEquals("There is no #999 in acme/shop-web.", book.addFailure)
        assertEquals(1, added.size)
    }

    @Test
    fun twoAreWatchedAtOnce() = runTest {
        start()
        val book = book
        book.show()
        runCurrent()
        val gate = fake.hold("pullRequests.watch")
        book.watch(book.pullLink(215), true)
        book.watch(book.pullLink(216), false)
        assertTrue(book.busy(book.find(215).key))
        assertTrue(book.busy(book.find(216).key))
        book.watch(book.pullLink(215), true)
        runCurrent()
        assertEquals(2, fake.params("pullRequests.watch").size)
        assertTrue(book.busy(book.find(215).key))
        assertFalse(book.busy(book.find(216).key))
        gate.complete(Unit)
        runCurrent()
        assertTrue(book.pullLink(215).watch?.on == true)
        assertNull(book.pullLink(216).watch)
        assertFalse(book.busy(book.find(215).key))
        fake.failNext("pullRequests.watch", "pull_request_closed", "It is closed.")
        book.watch(book.pullLink(215), false)
        runCurrent()
        assertEquals("Could not change whether you watch #215. It is closed.", book.notice)
        assertTrue(book.pullLink(215).watch?.on == true)
    }

    @Test
    fun onlyTheLastBooksAreKept() = runTest {
        start()
        val first = book
        val shown = machine.links.book("shown")
        shown.show()
        repeat(20) { machine.links.book("other-$it") }
        assertSame(shown, machine.links.book("shown"))
        assertNotSame(first, book)
    }
}
