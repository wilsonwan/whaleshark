package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertEquals
import org.junit.Test

class MachineEntryTest {
    private val address = Address("box.lan", 22)

    private fun entry(
        id: String = "m1",
        name: String = "Box",
        user: String = "wilson",
        addresses: List<Address> = listOf(address),
    ) = MachineEntry(id, name, user, addresses)

    private fun invalid(build: () -> MachineEntry) {
        thrown<IllegalArgumentException>(build)
    }

    @Test
    fun oneToFourAddressesAreAllowed() {
        for (count in 1..4) assertEquals(
            count,
            entry(addresses = List(count) { address }).addresses.size,
        )
        invalid { entry(addresses = emptyList()) }
        invalid { entry(addresses = List(5) { address }) }
    }

    @Test
    fun theUserIsNonEmptyWithoutControlCharactersOrALeadingDash() {
        invalid { entry(user = "") }
        invalid { entry(user = "wil\nson") }
        invalid { entry(user = "wil\u0000son") }
        invalid { entry(user = "-oProxyCommand=x") }
        assertEquals("a-b", entry(user = "a-b").user)
    }

    @Test
    fun theIdIsOneTo128Characters() {
        entry(id = "i".repeat(128))
        invalid { entry(id = "i".repeat(129)) }
        invalid { entry(id = "") }
    }

    @Test
    fun theNameIsNotEmpty() {
        invalid { entry(name = "") }
    }
}
