package io.github.wilsonwan.whaleshark.machines

import org.junit.Assert.assertEquals
import org.junit.Test

class CarryingNetworksTest {
    private var changes = 0
    private val networks = CarryingNetworks<String>(online = true) { changes++ }

    @Test
    fun theNetworksThatAreThereAtFirstAreNoChange() {
        networks.available("wifi")
        networks.available("mobile")
        assertEquals(0, changes)
    }

    @Test
    fun theFirstNetworkIsAChangeForAPhoneThatHadNone() {
        val offline = CarryingNetworks<String>(online = false) { changes++ }
        offline.available("wifi")
        offline.available("mobile")
        assertEquals(1, changes)
    }

    @Test
    fun aNetworkAfterTheLastOneWentIsOneChange() {
        networks.available("wifi")
        networks.lost("wifi")
        assertEquals(0, changes)
        networks.available("wifi")
        assertEquals(1, changes)
    }

    @Test
    fun goingOverToTheOtherNetworkIsAChange() {
        networks.available("wifi")
        networks.available("mobile")
        networks.lost("wifi")
        assertEquals(1, changes)
    }
}
