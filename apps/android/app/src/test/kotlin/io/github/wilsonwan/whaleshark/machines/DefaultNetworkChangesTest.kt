package io.github.wilsonwan.whaleshark.machines

import org.junit.Assert.assertEquals
import org.junit.Test

class DefaultNetworkChangesTest {
    private var changes = 0
    private val networks = DefaultNetworkChanges<String>(online = true) { changes++ }

    @Test
    fun theFirstNetworkIsNoChange() {
        networks.available("wifi")
        assertEquals(0, changes)
        networks.available("wifi")
        assertEquals(0, changes)
    }

    @Test
    fun theFirstNetworkIsAChangeForAPhoneThatHadNone() {
        val offline = DefaultNetworkChanges<String>(online = false) { changes++ }
        offline.available("wifi")
        offline.available("wifi")
        assertEquals(1, changes)
    }

    @Test
    fun anotherNetworkIsAChange() {
        networks.available("wifi")
        networks.available("mobile")
        assertEquals(1, changes)
        networks.available("wifi")
        assertEquals(2, changes)
    }

    @Test
    fun theSameNetworkBackAfterALossIsOneChange() {
        networks.available("wifi")
        networks.lost()
        assertEquals(0, changes)
        networks.available("wifi")
        networks.available("wifi")
        assertEquals(1, changes)
    }

    @Test
    fun anotherNetworkAfterALossIsOneChange() {
        networks.available("wifi")
        networks.lost()
        networks.available("mobile")
        networks.available("mobile")
        assertEquals(1, changes)
    }
}
