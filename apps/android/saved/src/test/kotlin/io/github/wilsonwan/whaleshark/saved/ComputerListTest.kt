@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Test

class ComputerListTest {
    private val kiln =
        ListedComputer(
            "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
            "Kiln",
            user = "ada",
            addresses = listOf(ListedAddress("192.0.2.7", 22)),
            hostKeys = listOf(ListedKey("ssh-ed25519", "AAAA")),
        )
    private val lathe = kiln.copy(id = "2f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10", name = "Lathe")
    private val name = Computers.settingName(kiln.id)

    private val SharedSettings.names
        get() = computers.entries.value.map { it.name }

    @Test
    fun itIsKeptByNameAndOnlyAChangeIsStamped() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        phone.computers.saw(lathe)
        phone.computers.saw(kiln)
        assertEquals(listOf("Kiln", "Lathe"), phone.names)
        val before = storage.stamp(name)
        phone.computers.saw(kiln.copy())
        assertEquals(before, storage.stamp(name))
        phone.computers.saw(kiln.copy(name = "Oven"))
        assertNotEquals(before, storage.stamp(name))
        assertEquals(listOf("Lathe", "Oven"), phone.names)
        assertEquals(listOf("Lathe", "Oven"), phone(storage).names)
    }

    @Test
    fun itTravelsWithTheSettingsAndIsNoChoiceToTellOf() = runTest {
        val phone = phone()
        phone.computers.saw(kiln)
        val studio = computer()
        studio.savedSettings.keep(name, kiln.copy(name = "Oven").json(), NOW + 1000)
        studio.savedSettings.keep(Computers.settingName(lathe.id), lathe.json(), NOW)
        advanceTimeBy(10_000)
        meet(phone, "studio", studio)
        assertEquals(listOf("Lathe", "Oven"), phone.names)
        assertFalse(phone.joinedToTell.value)
    }

    @Test
    fun hidingStaysOnThisPhone() = runTest {
        val phone = phone()
        val studio = computer()
        meet(phone, "studio", studio)
        phone.computers.saw(kiln)
        phone.computers.hide(kiln.id)
        assertEquals(emptyList<String>(), phone.names)
        advanceTimeBy(1000)
        assertEquals(setOf(name), studio.puts().flatMap { it.keys }.toSet())
        phone.computers.show(kiln.id)
        assertEquals(listOf("Kiln"), phone.names)
    }

    @Test
    fun whatIsNoComputerOrSaysAnotherIdIsLeftOut() = runTest {
        val storage =
            MemoryStorage()
                .earlier(name, lathe.json())
                .earlier(Computers.settingName(lathe.id), lathe.copy(user = "-x").json())
        assertEquals(emptyList<String>(), phone(storage).names)
    }
}
