package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DeviceList
import io.github.wilsonwan.whaleshark.protocol.DevicePlatform
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.DeviceTools
import org.junit.Assert.assertEquals
import org.junit.Test

class OwnDeviceTest {
    private fun phone(id: String, mark: String?) =
        Device(
            id = id,
            name = "Phone",
            kind = DeviceKind.PHONE,
            platform = DevicePlatform.ANDROID,
            version = "17",
            state = DeviceState.READY,
            use = null,
            mark = mark,
        )

    @Test
    fun theMarkIsTheOneThatTheServerMakes() {
        assertEquals(
            "35c35ed6521f701b71455adb2b7fff8b",
            markOf("0b9c1f3e-5d2a-4c7b-8e6f-1a2b3c4d5e6f\n"),
        )
    }

    @Test
    fun onlyThePhoneWithTheOwnMarkIsLeftOut() {
        val others = listOf(phone("other", "b".repeat(32)), phone("unknown", null))
        val list = DeviceList(DeviceTools.READY, listOf(phone("own", "a".repeat(32))) + others)
        assertEquals(others, list.without("a".repeat(32)).devices)
        assertEquals(list, list.without(null))
    }
}
