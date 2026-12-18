package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.KnownHosts
import java.io.IOException
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SavedMachinesTest {
    @get:Rule val folder = TemporaryFolder()
    private val known by lazy { KnownHosts(folder.root) }
    private val store by lazy { SavedMachines(folder.root, known) }
    private val file
        get() = folder.root.resolve("machines.json")

    private val code = parsePairing(EXAMPLE)
    private val entry = code.form.entry("id")
    private val first = entry.addresses.first()
    private val second = entry.addresses.last()

    @Test
    fun roundTripOnlyEntryFields() {
        assertNull(known.find(entry.id, first))
        store.write(listOf(entry), entry, code.pins)
        assertEquals(Saved(listOf(entry)), store.read())
        assertEquals(
            """[{"id":"id","name":"studio","user":"sam","addresses":[{"host":"100.101.102.103","port":22},{"host":"192.168.1.20","port":22}]}]""",
            file.readText(),
        )
        for ((address, key) in code.pins) assertEquals(key, known.find(entry.id, address))
    }

    @Test
    fun conflictRollsBackOnlyNewPins() {
        val prior = HostKey("ssh-ed25519", byteArrayOf(1))
        known.trust(entry.id, second, prior)
        assertThrows(IOException::class.java) { store.write(listOf(entry), entry, code.pins) }
        assertEquals(prior, known.find(entry.id, second))
        assertNull(known.find(entry.id, first))
        assertFalse(file.exists())
    }

    @Test
    fun failedRenameLeavesNoPinsOrTemporaryFile() {
        assertTrue(file.mkdir())
        assertThrows(IOException::class.java) { store.write(listOf(entry), entry, code.pins) }
        for (address in entry.addresses) assertNull(known.find(entry.id, address))
        assertFalse(folder.root.list()!!.any { it.endsWith(".tmp") })
    }

    @Test
    fun badDataIsSetAsideOnceAndTheNextReadIsEmpty() {
        store.write(listOf(entry))
        val good = file.readText()
        file.writeText(good.padEnd(65536))
        assertEquals(listOf(entry), store.read().entries)
        for (text in
            listOf(
                good.padEnd(65537),
                "not json",
                "{}",
                "[{}]",
                good.replace("sam", "-sam"),
                good.replace("22", "\"22\""),
                good.replace("studio", " studio"),
                "[".repeat(65536),
            )) {
            file.writeText(text)
            assertEquals(Saved(emptyList(), true), store.read())
            assertEquals(text, folder.root.resolve("machines.json.bad").readText())
            assertEquals(Saved(emptyList()), store.read())
        }
    }

    @Test
    fun oversizedWriteDoesNotReplaceSavedFileOrPinKeys() {
        store.write(listOf(entry))
        val exact = SavedMachines(folder.root, known, file.length().toInt())
        exact.write(listOf(entry))
        val larger = entry.copy(name = "longer name")
        assertThrows(IOException::class.java) { exact.write(listOf(larger), larger, code.pins) }
        assertEquals(listOf(entry), exact.read().entries)
        assertNull(known.find(entry.id, first))
    }

    @Test
    fun thirtyTwoEntriesFitAndTheNextDoesNot() {
        val entries = List(32) { entry.copy(id = "$it", name = "work$it") }
        store.write(entries)
        assertEquals(entries, store.read().entries)
        assertEquals(
            FULL,
            assertThrows(IllegalArgumentException::class.java) { store.write(entries + entry) }
                .message,
        )
        val twins = listOf(entry, entry.copy(id = "other"))
        store.write(twins)
        assertEquals(twins, store.read().entries)
        store.write(entries)
        assertThrows(IllegalArgumentException::class.java) {
            store.write(listOf(entry, entry.copy(name = "new")))
        }
        assertEquals(entries, store.read().entries)
    }
}
