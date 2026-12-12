package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VerifiedTargetTest {
    @Test
    fun matchingRequiresTheSameOwnerMachineUserAddressAndKey() {
        val owner = Any()
        val first = Address("127.0.0.1", 2222)
        val second = first.copy(port = 2223)
        val entry = MachineEntry("machine", "Box", "me", listOf(first, second))
        val key = hostKeyOf(ed25519Pair())
        val target = VerifiedTarget(owner, entry, first, key)
        assertTrue(
            target.sameTarget(VerifiedTarget(owner, entry, first, HostKey(key.type, key.blob)))
        )
        assertFalse(target.sameTarget(VerifiedTarget(Any(), entry, first, key)))
        assertFalse(target.sameTarget(VerifiedTarget(owner, entry.copy(id = "other"), first, key)))
        assertFalse(
            target.sameTarget(VerifiedTarget(owner, entry.copy(user = "other"), first, key))
        )
        assertFalse(target.sameTarget(VerifiedTarget(owner, entry, second, key)))
        assertFalse(
            target.sameTarget(VerifiedTarget(owner, entry, first, hostKeyOf(ed25519Pair())))
        )
    }
}
