package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.HubCursor
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.saved.Settings
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HubChoiceTest {
    @Test
    fun onlyAChangeFromAKnownHubIsAnnounced() = runTest {
        val storage = MemoryStorage()
        val kept = MemoryStorage()
        val (choice, shared) = choice(storage, kept)
        shared[Settings.hub] = KILN
        assertFalse(choice.state.value.replacement)
        val (later, settings) = choice(storage, kept)
        assertFalse(later.state.value.replacement)
        settings[Settings.hubReach] = true
        assertFalse(later.state.value.replacement)
        settings[Settings.hub] = LAMP
        assertTrue(later.state.value.replacement)
        val (again) = choice(storage, kept)
        assertTrue(again.state.value.replacement)
        again.setAside()
        assertTrue(choice(storage, kept).first.state.value.setAside)
        again.choose(DESK)
        assertFalse(again.state.value.replacement)
        again.choose(null)
        assertFalse(again.state.value.replacement)
    }

    @Test
    fun aHubThatAnotherDeviceChoseIsOnlyAQuestion() = runTest {
        val storage = MemoryStorage()
        val (choice, shared) = choice(storage)
        assertEquals(ChosenHub(), choice.state.value)
        shared[Settings.hub] = KILN
        assertEquals(KILN, choice.state.value.computer)
        assertNull(choice.state.value.used)
        choice.setAside()
        assertTrue(choice.state.value.setAside)
        choice.confirm()
        assertEquals(KILN, choice.state.value.used)
        shared[Settings.hub] = LAMP
        assertEquals(ChosenHub(LAMP, replacement = true), choice.state.value)
        shared[Settings.hub] = KILN
        assertNull("an earlier answer does not come back", choice.state.value.used)
    }

    @Test
    fun theAnswerAndThePlaceInTheNoticesOutliveTheApp() = runTest {
        val storage = MemoryStorage()
        val kept = MemoryStorage()
        val (choice) = choice(storage, kept)
        choice.choose(KILN)
        choice.stay(false)
        choice.cursor = HubCursor("an epoch", 12)
        choice.leave(DESK, listOf(NamedComputer(LAMP, "Lamp")))
        choice.removed = listOf(NamedComputer(DESK, "Desk"))
        val later = choice(storage, kept).first
        assertEquals(KILN, later.state.value.used)
        assertFalse(later.state.value.stay)
        assertEquals(HubCursor("an epoch", 12), later.cursor)
        assertEquals(listOf(NamedComputer(LAMP, "Lamp")), later.left.value)
        assertEquals(DESK, later.earlier)
        assertEquals(listOf(NamedComputer(DESK, "Desk")), later.removed)
        later.choose(LAMP)
        assertNull("another hub counts from the start", later.cursor)
        later.cleaned(setOf(LAMP))
        assertEquals(emptyList<NamedComputer>(), choice(storage, kept).first.left.value)
    }

    @Test
    fun reachingThroughTheHubIsUsedOnlyOnceItIsWantedOnThisPhone() = runTest {
        val storage = MemoryStorage()
        val kept = MemoryStorage()
        val (choice, shared) = choice(storage, kept)
        choice.choose(KILN)
        shared[Settings.hubReach] = true
        assertEquals(Reach(on = true), choice.state.value.reach)
        choice.letReach(true)
        choice.leaveOut(LAMP, out = true)
        val reach = Reach(on = true, used = true, leftOut = setOf(LAMP))
        assertEquals(reach, choice(storage, kept).first.state.value.reach)
        choice.choose(DESK)
        assertEquals("it goes along to the next hub", reach, choice.state.value.reach)
        shared[Settings.hub] = KILN
        assertFalse("not to one from elsewhere", choice.state.value.reach.used)
        choice.confirm()
        assertTrue(choice.state.value.reach.used)
        shared[Settings.hubReach] = false
        shared[Settings.hubReach] = true
        assertFalse("another device's off ends it here", choice.state.value.reach.used)
        choice.letReach(true)
        choice.choose(null)
        assertFalse(shared[Settings.hubReach])
        assertEquals(Reach(leftOut = setOf(LAMP)), choice.state.value.reach)
    }

    @Test
    fun nothingIsLeftToCleanUpOnceTheEarlierHubIsTheHubAgain() = runTest {
        val (choice, shared) = choice()
        choice.choose(KILN)
        choice.leave(KILN, listOf(NamedComputer(LAMP, "Lamp")))
        choice.choose(null)
        shared[Settings.hub] = DESK
        assertEquals(listOf(NamedComputer(LAMP, "Lamp")), choice.left.value)
        shared[Settings.hub] = KILN
        assertEquals(emptyList<NamedComputer>(), choice.left.value)
        assertNull(choice.earlier)
    }

    @Test
    fun dismissingAReportSurvivesRestartAndLaterSharing() = runTest {
        val storage = MemoryStorage()
        choice(storage).first.setAside(KILN)
        val (choice, shared) = choice(storage)
        assertEquals(KILN, choice.state.value.dismissed)
        shared[Settings.hub] = KILN
        assertTrue(choice.state.value.setAside)
        choice.confirm()
        choice.letReach(true)
        choice.stopUsing()
        assertNull(choice.state.value.used)
        assertFalse(choice.state.value.reach.used)
        assertTrue(shared[Settings.hubReach])
        assertEquals(KILN, shared[Settings.hub])
        shared[Settings.hub] = LAMP
        assertFalse(choice.state.value.setAside)
    }

    @Test
    fun aDamagedListIsEmpty() = runTest {
        val storage = MemoryStorage(mutableMapOf("left" to "{", "removed" to "[]", "cursor" to "x"))
        val (choice) = choice(storage)
        assertEquals(emptyList<NamedComputer>(), choice.left.value)
        assertEquals(emptyList<NamedComputer>(), choice.removed)
        assertNull(choice.cursor)
    }
}
