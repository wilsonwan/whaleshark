package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class MachineIdentityTest {
    @Test
    fun theIconsEqualTheExportedOnes() {
        assertEquals(
            ExportedExamples.root.getValue("machineIcons").jsonArray.map {
                it.jsonPrimitive.content
            },
            MachineIcon.entries.map { it.wire },
        )
    }

    @Test
    fun anUnknownChoiceFallsBackToTheDetectedIcon() {
        fun icon(chosen: String?, detected: String?) =
            EntityData.Machine("box", icon = chosen, detectedIcon = detected).knownIcon
        assertEquals(MachineIcon.LAPTOP, icon("laptop", "server"))
        assertEquals(MachineIcon.SERVER, icon("", "server"))
        assertEquals(MachineIcon.SERVER, icon("spaceship", "server"))
        assertNull(icon("spaceship", "submarine"))
        assertNull(icon(null, null))
    }

    @Test
    fun namesAreTrimmedAndBounded() {
        val longest = "😀".repeat(64)
        assertEquals(longest, displayName(" $longest "))
        assertEquals("", displayName("  "))
        for (bad in listOf(longest + "a", "a\tb", "a\u0085b")) {
            assertNull(displayName(bad))
            assertThrows(IllegalArgumentException::class.java) { updateIdentity(bad, null) }
        }
    }

    @Test
    fun onlyWhatChangesIsSent() {
        assertEquals(setOf("displayName"), updateIdentity("Studio", null).params.keys)
        assertEquals(setOf("displayIcon"), updateIdentity(null, "").params.keys)
        assertThrows(IllegalArgumentException::class.java) { updateIdentity(null, null) }
        assertThrows(IllegalArgumentException::class.java) { updateIdentity(null, "spaceship") }
    }
}
