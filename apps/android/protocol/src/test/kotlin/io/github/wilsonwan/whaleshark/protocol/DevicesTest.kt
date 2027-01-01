package io.github.wilsonwan.whaleshark.protocol

import java.nio.ByteBuffer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

internal fun compareDevices(raw: JsonObject, read: DeviceList) {
    fun JsonObject.text(key: String) = this[key]?.jsonPrimitive?.contentOrNull
    assertEquals(raw.text("tools"), read.tools.name.lowercase())
    assertEquals("androidOff" in raw, read.androidOff)
    val devices = raw.getValue("devices").jsonArray.map { it.jsonObject }
    assertEquals(devices.size, read.devices.size)
    for ((one, device) in devices.zip(read.devices)) {
        assertEquals(one.text("id"), device.id)
        assertEquals(one.text("offId"), device.offId)
        assertEquals(one.text("name"), device.name)
        assertEquals(one.text("kind"), device.kind.name.lowercase())
        assertEquals(one.text("platform"), device.platform.name.lowercase())
        assertEquals(one.text("version"), device.version)
        assertEquals(one.text("mark"), device.mark)
        assertEquals(one.text("connection"), device.connection?.name?.lowercase())
        assertEquals("isAsleep" in one, device.isAsleep)
        assertEquals("isEmpty" in one, device.isEmpty)
        assertEquals(one.text("waitsFor"), device.waitsFor)
        val build = one["build"]?.jsonObject
        assertEquals(build?.text("id"), device.opened?.build)
        assertEquals(build?.text("state"), device.opened?.state?.name?.lowercase())
        assertEquals(build?.text("problem"), device.opened?.problem)
        assertEquals(one.text("state"), device.state.name.lowercase())
        assertEquals("isTablet" in one, device.isTablet)
        assertEquals("isStopping" in one, device.isStopping)
        assertEquals(one.text("waitsFor"), device.waitsFor)
        assertEquals(one.text("failure"), device.failure?.name?.lowercase())
        assertEquals(one.text("problem") == "usb-rules", device.needsUsbRules)
        val settings = one["settings"]?.jsonObject
        assertEquals(settings?.text("size"), device.settings?.size?.name?.lowercase())
        assertEquals(settings?.text("version"), device.settings?.version)
        assertEquals(settings?.text("memory"), device.settings?.memory?.toString())
        val use = one["use"]?.jsonObject
        assertEquals(use?.text("session"), device.use?.session)
        assertEquals(use?.text("act"), device.use?.act?.name?.lowercase())
        val person = use?.get("person")?.jsonObject
        assertEquals(person == null, device.use?.person == null)
        assertEquals(person?.text("goesOnIn"), device.use?.person?.goesOnIn?.toString())
    }
    val emulators = raw["emulators"]?.jsonObject
    assertEquals(emulators?.text("atOnce"), read.emulators?.atOnce?.toString())
    assertEquals(emulators?.text("memory"), read.emulators?.memory?.toString())
    assertEquals(
        emulators?.text("problem"),
        read.emulators?.problem?.name?.lowercase()?.replace('_', '-'),
    )
    assertEquals(emulators?.contains("isSlow") == true, read.emulators?.isSlow == true)
    assertEquals(
        emulators?.get("versions")?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty(),
        read.emulators?.versions.orEmpty(),
    )
    assertEquals(emulators?.contains("hasMoreVersions") == true, read.emulators?.hasMore == true)
    val setup = raw["setup"]?.jsonObject
    assertEquals(setup?.text("for")?.let { it == "emulators" }, read.setup?.forEmulators)
    assertEquals(setup?.text("version"), read.setup?.version)
    assertEquals(setup?.text("problem"), read.setup?.problem)
    val progress = setup?.get("progress")?.jsonObject
    assertEquals(progress?.text("received"), read.setup?.progress?.received?.toString())
    assertEquals(progress?.text("total"), read.setup?.progress?.total?.toString())
    assertEquals(progress?.text("secondsLeft"), read.setup?.progress?.secondsLeft?.toString())
    assertEquals(
        progress?.contains("isUnpacking") == true,
        read.setup?.progress?.isUnpacking == true,
    )
}

class DevicesTest {
    @Test
    fun sessionReadersIncludeTheDeviceControlsAndHelperSettings() {
        for (method in
            listOf(
                DeviceMethods.conditions,
                DeviceMethods.setCondition,
                DeviceMethods.helperStatus,
                DeviceMethods.setHelpers,
            )) assertEquals(method, SessionMethods.readers[method.name])
    }

    @Test
    fun conditionsUseTheCurrentTransferAndRejectInvalidPresets() {
        assertEquals(JsonPrimitive(21L), deviceConditions(21).params["transfer"])
        val call = setDeviceCondition(21, DeviceConditionChange.Location(-12.0, 90.5))
        assertEquals("devices.setCondition", call.method.name)
        val location = call.params.getValue("change").jsonObject
        assertEquals(JsonPrimitive(-12.0), location["latitude"])
        assertEquals(JsonPrimitive(90.5), location["longitude"])
        assertEquals(JsonPrimitive(false), setDeviceHelpers(false).params["enabled"])
        for (change in
            listOf(
                DeviceConditionChange.Appearance("auto"),
                DeviceConditionChange.FontScale(1.15),
                DeviceConditionChange.Network("fast"),
                DeviceConditionChange.Folded(false),
            )) {
            assertTrue(
                "value" in setDeviceCondition(1, change).params.getValue("change").jsonObject
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            DeviceConditionChange.Location(Double.NaN, 0.0)
        }
        assertThrows(IllegalArgumentException::class.java) {
            DeviceConditionChange.Location(90.0, -181.0)
        }
        assertThrows(IllegalArgumentException::class.java) { DeviceConditionChange.FontScale(1.2) }
    }

    private val events = ExportedExamples.table("events")

    private fun size(width: Int, height: Int) =
        ByteBuffer.allocate(5).put(1).putShort(width.toShort()).putShort(height.toShort()).array()

    private fun picture(flags: Int, time: Long, size: Int, bytes: ByteArray) =
        ByteBuffer.allocate(10 + bytes.size)
            .put(2)
            .put(flags.toByte())
            .putInt(time.toInt())
            .putInt(size)
            .put(bytes)
            .array()

    private fun more(vararg bytes: Byte) = byteArrayOf(3) + bytes

    @Test
    fun eventsTellWhatChanged() {
        for (data in events.objects("devices.changed")) {
            val change = readDeviceChange(Event("devices.changed", data))
            compareDevices(data, (change as DeviceChange.Changed).list)
        }
        for (data in events.objects("devices.ended")) {
            val change = readDeviceChange(Event("devices.ended", data)) as DeviceChange.Ended
            assertEquals(data.getValue("transfer").jsonPrimitive.content, "${change.transfer}")
            assertEquals(data.string("reason"), change.ending.name.lowercase())
        }
        assertNull(readDeviceChange(Event("terminals.removed", JsonObject(emptyMap()))))
        assertThrows(JsonReadException::class.java) {
            readDeviceChange(
                Event(
                    "devices.ended",
                    JsonObject(
                        mapOf("transfer" to JsonPrimitive(1), "reason" to JsonPrimitive("bored"))
                    ),
                )
            )
        }
    }

    @Test
    fun anActOfALaterVersionIsLeftOut() {
        val used =
            events
                .objects("devices.changed")
                .flatMap { it.getValue("devices").jsonArray }
                .map { it.jsonObject }
                .first { "use" in it }
        fun read(use: JsonObject): DeviceUse? {
            val device = JsonObject(used + ("use" to use))
            val list =
                mapOf("tools" to JsonPrimitive("ready"), "devices" to JsonArray(listOf(device)))
            val change = readDeviceChange(Event("devices.changed", JsonObject(list)))
            return (change as DeviceChange.Changed).list.devices.single().use
        }
        val session = JsonPrimitive("s1")
        assertEquals(
            DeviceUse("s1", null, null),
            read(JsonObject(mapOf("session" to session, "act" to JsonPrimitive("juggle")))),
        )
        val late = JsonObject(mapOf("goesOnIn" to JsonPrimitive(11)))
        assertThrows(JsonReadException::class.java) {
            read(JsonObject(mapOf("session" to session, "person" to late)))
        }
    }

    @Test
    fun settingsOfALaterVersionAreLeftOut() {
        val made =
            events
                .objects("devices.changed")
                .flatMap { it.getValue("devices").jsonArray }
                .map { it.jsonObject }
                .first { "settings" in it }
        fun read(vararg changes: Pair<String, JsonPrimitive>): Device {
            val settings = JsonObject(made.getValue("settings").jsonObject + changes)
            val device =
                JsonObject(made + ("settings" to settings) + ("failure" to JsonPrimitive("rust")))
            val list =
                mapOf("tools" to JsonPrimitive("ready"), "devices" to JsonArray(listOf(device)))
            val change = readDeviceChange(Event("devices.changed", JsonObject(list)))
            return (change as DeviceChange.Changed).list.devices.single()
        }
        assertEquals(6, read("memory" to JsonPrimitive(6)).settings?.memory)
        assertNull(read().failure)
        assertNull(read("memory" to JsonPrimitive(7)).settings)
        assertNull(read("size" to JsonPrimitive("watch")).settings)
    }

    @Test
    fun anAddressOfAPhoneHasAHostAndAPort() {
        for (address in
            listOf("192.168.0.7:37123", "[fd7a:115c:a1e0::7]:37123", "pixel.lan:5555")) assertTrue(
            isPhoneAddress(address)
        )
        for (text in
            listOf("", "192.168.0.7", "192.168.0.7:", "a b:5555", "10.0.0.7:123456")) assertFalse(
            isPhoneAddress(text)
        )
    }

    @Test
    fun aSetupOfALaterVersionIsLeftOut() {
        fun read(kind: String): DeviceSetup? {
            val setup = JsonObject(mapOf("for" to JsonPrimitive(kind)))
            val list =
                mapOf(
                    "tools" to JsonPrimitive("missing"),
                    "devices" to JsonArray(emptyList()),
                    "setup" to setup,
                )
            val change = readDeviceChange(Event("devices.changed", JsonObject(list)))
            return (change as DeviceChange.Changed).list.setup
        }
        assertEquals(DeviceSetup(false, null, null, null), read("phones"))
        assertNull(read("watches"))
    }

    @Test
    fun aPictureIsPutTogetherFromItsFrames() {
        val images = DeviceImages()
        assertEquals(DeviceImage.Pause, images.receive(byteArrayOf(4)))
        assertEquals(DeviceImage.Size(1080, 40000), images.receive(size(1080, 40000)))
        assertNull(images.receive(picture(1, 0xFFFFFFFFL, 5, byteArrayOf(1, 2))))
        assertNull(images.receive(more(3)))
        val whole = images.receive(more(4, 5)) as DeviceImage.Picture
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), whole.bytes)
        assertTrue(whole.isFull)
        assertFalse(whole.isFile)
        assertEquals(0xFFFFFFFFL, whole.time)
        val next = images.receive(picture(2, 7, 1, byteArrayOf(9))) as DeviceImage.Picture
        assertFalse(next.isFull)
        assertTrue(next.isFile)
    }

    @Test
    fun framesThatDoNotFollowAreRefused() {
        val begun = picture(1, 0, 3, byteArrayOf(1))
        for (frames in
            listOf(
                listOf(more(1)),
                listOf(begun, begun),
                listOf(begun, more(1, 2, 3)),
                listOf(picture(1, 0, 0, byteArrayOf(1))),
                listOf(picture(1, 0, -1, byteArrayOf(1))),
                listOf(picture(1, 0, 17 * 1024 * 1024, byteArrayOf(1))),
            )) {
            val images = DeviceImages()
            for (frame in frames.dropLast(1)) assertNull(images.receive(frame))
            assertThrows(IllegalStateException::class.java) { images.receive(frames.last()) }
        }
    }

    @Test
    fun framesOfALaterServerAreLeftOut() {
        val images = DeviceImages()
        for (frame in
            listOf(byteArrayOf(), byteArrayOf(9, 1), byteArrayOf(1, 0), size(0, 5))) assertNull(
            images.receive(frame)
        )
    }

    @Test
    fun answersAreShortFrames() {
        assertArrayEquals(byteArrayOf(1, 0, 1, 0, 2), DeviceAnswers.confirm(65538))
        assertArrayEquals(byteArrayOf(1, 0, 0, 0, 5), DeviceAnswers.confirm((1L shl 32) + 5))
        assertArrayEquals(byteArrayOf(2), DeviceAnswers.renew())
        assertArrayEquals(byteArrayOf(10, 4, 56, 2, 96), DeviceAnswers.shown(1080, 608))
        assertArrayEquals(byteArrayOf(10, -1, -1, 0, 1), DeviceAnswers.shown(70_000, 1))
    }

    @Test
    fun aSizeAlsoTellsTheSizeOfAScreenWhosePicturesAreSmaller() {
        val frame = byteArrayOf(1, 5, 0, 2, -48, 7, -128, 4, 56)
        val screen = DeviceImage.Size(1920, 1080)
        assertEquals(DeviceImage.Size(1280, 720, screen), DeviceImages().receive(frame))
        assertEquals(DeviceImage.Size(1280, 720), DeviceImages().receive(frame.copyOf(7)))
    }

    @Test
    fun answersGoOutOnlyWhileTheConnectionIsOpen() {
        val server = FakeServer()
        server.connection.sendData(7, byteArrayOf(2))
        assertEquals(0, server.bytesWritten)
        server.accept()
        val before = server.bytesWritten
        server.connection.sendData(7, byteArrayOf(2))
        assertEquals(
            frame(DATA_KIND, header(7) + byteArrayOf(2)).size,
            server.bytesWritten - before,
        )
    }
}
