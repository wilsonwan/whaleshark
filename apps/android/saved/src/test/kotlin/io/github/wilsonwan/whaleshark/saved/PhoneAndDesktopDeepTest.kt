package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.SettingsScope
import io.github.wilsonwan.whaleshark.protocol.changeSettings
import io.github.wilsonwan.whaleshark.protocol.followSharedSettings
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

private const val PREFIX = "server.branchPrefix"
private const val FAVORITES = "server.favorites/"

/** A phone, a desktop app and servers that are all real, except for the screen and SSH. */
class PhoneAndDesktopDeepTest {
    private class World(val servers: RealServers, val scope: CoroutineScope) {
        val storage = MemoryStorage()
        val phone = SharedSettings(storage, scope)
        private val machines = mutableMapOf<String, SocketMachine>()

        suspend fun start(computer: String) {
            val socket = (servers.ask("start", computer) as JsonPrimitive).content
            if (computer !in machines) machines[computer] = SocketMachine(scope, socket)
        }

        fun machine(computer: String) = machines.getValue(computer)

        suspend fun connectPhone(computer: String) {
            machine(computer).connect()
            phone.follow(computer, machine(computer))
        }

        suspend fun phoneInStep(vararg computers: String) {
            for (computer in computers) eventually(
                "the phone in step with $computer",
                { phone.inStep.value[computer] },
            ) {
                it == InStep.Same
            }
        }

        suspend fun desktopInStep(vararg computers: String) {
            for (computer in computers) eventually(
                "the desktop in step with $computer",
                { servers.ask("inStep", computer) },
            ) {
                it == text("in-step")
            }
        }

        suspend fun change(computer: String, call: SessionCall<*>) =
            machine(computer).call(call.method.name, call.params)

        suspend fun favorite(computer: String, model: String, add: Boolean = true) {
            machine(computer)
                .call(
                    if (add) "favorites.add" else "favorites.remove",
                    buildJsonObject {
                        put("agent", "fake")
                        put("model", model)
                        if (add) put("name", model)
                    },
                )
        }

        suspend fun settings(computer: String, suits: (EntityData.Settings) -> Boolean) =
            eventually(
                "the settings on $computer",
                {
                    machine(computer)
                        .directory
                        .snapshot
                        .value
                        .entities
                        .values
                        .map { it.data }
                        .filterIsInstance<EntityData.Settings>()
                        .single()
                },
                suits,
            )

        /** Waits until the phone, the desktop app and the [computers] have one set of values. */
        suspend fun allTheSame(vararg computers: String) =
            eventually(
                    "one set of values",
                    {
                        listOf(storage.kept(), servers.ask("kept").jsonObject) +
                            computers.map { machine(it).kept() }
                    },
                ) {
                    it.distinct().size == 1
                }
                .first()
    }

    private fun world(test: suspend World.() -> Unit) {
        val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
        thread.use {
            val scope = CoroutineScope(thread + SupervisorJob())
            RealServers("android-settings.ts").use { servers ->
                runBlocking {
                    withContext(thread) {
                        World(servers, scope).run {
                            phone.load()
                            test()
                        }
                    }
                }
                scope.cancel()
            }
        }
    }

    @Test
    fun bothChangeOneSettingAndOneListWhileConnectedAndEndTheSame() = world {
        start("one")
        servers.ask("connect", "one")
        connectPhone("one")
        phoneInStep("one")
        desktopInStep("one")
        favorite("one", "small")
        servers.ask("change", text("theme"), text("light"))
        servers.ask("change", text("${FAVORITES}fake/large"), favoriteOfDesktop("large"))
        delay(5)
        phone[Settings.theme] = "dark"
        favorite("one", "small", add = false)
        favorite("one", "medium")
        phoneInStep("one")
        desktopInStep("one")
        eventually("three favorites", { storage.kept() }) {
            it.keys.count { name -> name.startsWith(FAVORITES) } == 3
        }
        val ends = allTheSame("one")
        assertEquals(text("dark"), ends["theme"])
        assertEquals(
            setOf("fake/medium", "fake/large"),
            ends.favorites(),
        )
        assertEquals(JsonNull, ends["${FAVORITES}fake/small"])
    }

    @Test
    fun aPhoneThatWasOfflineWinsWithTheLaterChangeWhicheverConnectsFirst() {
        for (phoneFirst in listOf(true, false)) world {
            start("one")
            servers.ask("change", text("theme"), text("light"))
            servers.ask("change", text("${FAVORITES}fake/large"), favoriteOfDesktop("large"))
            servers.ask("change", text("sidebar.order"), texts("bots", "forge", "automations"))
            delay(5)
            phone[Settings.theme] = "dark"
            phone[Settings.sidebarOrder] = listOf("automations", "forge", "bots", "usage")
            if (phoneFirst) {
                connectPhone("one")
                phoneInStep("one")
                servers.ask("connect", "one")
            } else {
                servers.ask("connect", "one")
                desktopInStep("one")
                connectPhone("one")
            }
            val ends =
                eventually("the favorite on the phone", { allTheSame("one") }) {
                    it.favorites() == setOf("fake/large")
                }
            assertEquals(text("dark"), ends["theme"])
            assertEquals(texts("automations", "forge", "bots", "usage"), ends["sidebar.order"])
        }
    }

    @Test
    fun aPhoneAndADesktopThatMeetTwoComputersInAnotherOrderEndTheSame() {
        for (phoneFirst in listOf(true, false)) world {
            for ((computer, prefix) in listOf("one" to "forge/", "two" to "kiln/")) {
                start(computer)
                machine(computer).connect()
                change(computer, changeSettings(SettingsChange(branchPrefix = prefix)))
                favorite(computer, computer)
                machine(computer).disconnect()
            }
            val meetings =
                listOf<suspend () -> Unit>(
                        {
                            for (computer in listOf("two", "one")) {
                                connectPhone(computer)
                                phoneInStep(computer)
                            }
                        },
                        {
                            for (computer in listOf("one", "two")) {
                                servers.ask("connect", computer)
                                desktopInStep(computer)
                            }
                        },
                    )
                    .let { if (phoneFirst) it else it.reversed() }
            for (meet in meetings) meet()
            val ends = allTheSame("one", "two")
            assertEquals(text("kiln/"), ends[PREFIX])
            assertEquals(setOf("fake/one", "fake/two"), ends.favorites())
            for (computer in listOf("one", "two")) settings(computer) {
                it.branchPrefix == "kiln/"
            }
        }
    }

    @Test
    fun aPhoneAloneCarriesBetweenTwoServersAndKeepsWhatIsForOneOnly() = world {
        for (computer in listOf("one", "two")) {
            start(computer)
            connectPhone(computer)
        }
        phoneInStep("one", "two")
        fun prefix(prefix: String, scope: SettingsScope) =
            changeSettings(SettingsChange(branchPrefix = prefix, scope = scope))
        change("two", prefix("kiln/", SettingsScope.HERE))
        change("one", prefix("private-looking/", SettingsScope.EVERYWHERE))
        change("one", changeSettings(SettingsChange(worktreeIdleDays = 7)))
        favorite("two", "medium")
        val own = settings("two") { it.worktreeIdleDays == 7 }
        assertEquals("kiln/", own.branchPrefix)
        assertEquals(setOf(FollowedSetting.BRANCH_PREFIX), own.onlyHere)
        change("two", followSharedSettings(listOf(FollowedSetting.BRANCH_PREFIX)))
        settings("two") { it.branchPrefix == "private-looking/" && it.onlyHere == emptySet<Any>() }

        servers.ask("stop", "two")
        eventually("the end of the connection", { phone.inStep.value["two"] }) {
            it is InStep.NotConnected
        }
        favorite("one", "medium", add = false)
        change("one", changeSettings(SettingsChange(worktreeIdleDays = 14)))
        phoneInStep("one")
        start("two")
        machine("two").connect()
        settings("two") { it.worktreeIdleDays == 14 }
        phoneInStep("two")
        assertEquals(emptySet<String>(), machine("two").kept().favorites())
        for (computer in listOf("one", "two")) assertFalse(
            "private-looking" in servers.ask("log", computer).toString()
        )
    }

    private fun favoriteOfDesktop(model: String) = buildJsonObject {
        put("name", model)
        put("provider", JsonNull)
        put("starred", 1)
    }

    private fun Map<String, Any>.favorites() = filter { (name, value) ->
        name.startsWith(FAVORITES) && value != JsonNull
    }
        .keys
        .map { it.removePrefix(FAVORITES) }
        .toSet()
}
