package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.io.IOException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadActionsTest {
    private val method = "attachments.upload"

    @Test
    fun twoUploadsPerMachineOpenInOrderAndCancellationFreesSlots() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val connection = machine.state.value as Connected
        val opened = mutableListOf<String>()
        val progress = mutableListOf<Pair<String, Long>>()
        fun upload(name: String) = async {
            actions.upload(
                connection,
                name,
                1,
                {
                    opened.add(name)
                    byteArrayOf(1).inputStream()
                },
            ) {
                progress.add(name to it)
            }
        }
        val hold = machine.hold(method)
        val secondHold = machine.hold(method)
        val first = upload("one")
        val second = upload("two")
        val removed = upload("three")
        val fourth = upload("four")
        val fifth = upload("five")
        settle()
        assertEquals(listOf("one", "two"), opened)
        assertEquals(listOf(0L, 1L), progress.filter { it.first == "two" }.map { it.second })
        assertTrue(actions.agents(connection) is Success)
        val other = fake()
        val result =
            testActions(other).upload(
                other.state.value as Connected,
                "file",
                0,
                {
                    byteArrayOf().inputStream()
                },
            ) {}
        assertTrue(result is Success)
        removed.cancelAndJoin()
        first.cancelAndJoin()
        assertTrue(fourth.await() is Success)
        assertTrue(fifth.await() is Success)
        assertEquals(listOf("one", "two", "four", "five"), opened)
        hold.complete(Unit)
        secondHold.complete(Unit)
        assertEquals("two", (second.await() as Success).value.name)
        assertTrue(upload("one").await() is Success)
        val transfers = machine.calls(method).map { it.number("transfer") }
        assertEquals(5, transfers.distinct().size)
    }

    @Test
    fun waitingUploadsFailWithoutOpeningAfterReconnect() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val connection = machine.state.value as Connected
        var opens = 0
        val held = List(2) { machine.hold(method) }
        val uploads =
            List(3) {
                async {
                    actions.upload(
                        connection,
                        "file",
                        0,
                        {
                            opens++
                            byteArrayOf().inputStream()
                        },
                    ) {}
                }
            }
        settle()
        assertEquals(2, opens)
        machine.drop()
        machine.connect()
        held.forEach { it.complete(Unit) }
        uploads.forEach { assertTrue(it.await() is Failure) }
        assertEquals(2, opens)
        assertEquals(2, machine.calls(method).size)
        val copy = (machine.state.value as Connected).copy()
        assertTrue(actions.upload(copy, "file", 0, { error("opened") }) {} is Failure)
    }

    @Test
    fun uploadFailuresOnlyShowBoundedMessages() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val connection = machine.state.value as Connected
        val special =
            mapOf(
                "too_many_uploads" to "Too many uploads at once. Try again when one finishes.",
                "storage_full" to "The machine has no room for this attachment.",
            )
        for (code in
            special.keys +
                listOf("timed_out", "invalid_params", "internal", "unknown_method", "future")) {
            machine.failNext(method, code, "x".repeat(301))
            val result = actions.upload(connection, "file", 0, { byteArrayOf().inputStream() }) {}
            assertEquals(Failure(special[code] ?: "x".repeat(300), code), result)
        }
        for (error in listOf(IOException("path"), SecurityException("uri"))) {
            val failure = actions.upload(connection, "file", 1, { throw error }) {}
            assertEquals(Failure("Could not read the attachment. Attach the file again."), failure)
        }
    }

    @Test
    fun staleConnectionsNeverReachUploadStartOrFirstSend() = runTest {
        val machine = fake()
        val original = machine.state.value as Connected
        val calls = mutableListOf<String>()
        val link =
            object : MachineLink by machine {
                override var state = MutableStateFlow(original)

                override suspend fun upload(connection: Connected, upload: Upload): JsonObject {
                    calls.add(method)
                    return machine.upload(connection, upload)
                }

                override suspend fun callOn(
                    connection: Connected,
                    method: String,
                    params: JsonObject,
                ): JsonObject {
                    calls.add(method)
                    return machine.callOn(connection, method, params)
                }
            }
        val actions = testActions(link)
        val stale = original.copy()
        assertTrue(actions.upload(stale, "file", 0, { error("opened") }) {} is Failure)
        assertTrue(actions.start("p", "fake", "hello", connection = stale) is StartResult.Refused)
        assertTrue(calls.isEmpty())
        val result =
            actions.start(
                "p",
                "fake",
                "hello",
                connection = original,
                onCreated = { link.state = MutableStateFlow(stale) },
            )
        assertTrue((result as StartResult.Started).sendFailure != null)
        assertEquals(listOf("sessions.start"), calls)
    }
}
