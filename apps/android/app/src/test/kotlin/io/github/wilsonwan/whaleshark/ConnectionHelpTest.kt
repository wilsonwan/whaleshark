package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.AddressCheck
import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.CheckStep
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.connection.UnreachableKind
import io.github.wilsonwan.whaleshark.connection.Way
import io.github.wilsonwan.whaleshark.connection.WayKind
import io.github.wilsonwan.whaleshark.machines.PhoneNetwork
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities

@RunWith(RobolectricTestRunner::class)
class HelpResultTest {
    private val home = Address("workbench.example", 2222)
    private val tailnet = Address("100.80.1.2", 22)
    private val entry = MachineEntry("m", "Workbench", "me", listOf(home, tailnet))
    private val online = PhoneNetwork(online = true, vpn = false)

    private fun result(check: AddressCheck?, network: PhoneNetwork = online) =
        HelpResult(network, listOfNotNull(check), 1, null)

    @Test
    fun stepsBeforeTheFailedOnePassAndLaterOnesAreNotChecked() {
        val found =
            result(
                AddressCheck(
                    home,
                    CheckStep.SignIn,
                    AttachResult.NeedsPerson(NeedsPersonReason.AuthRejected),
                )
            )
        assertEquals(HelpStep.SIGN_IN, found.failed)
        assertEquals(StepMark.PASSED, found.mark(HelpStep.IDENTITY))
        assertEquals(StepMark.FAILED, found.mark(HelpStep.SIGN_IN))
        assertEquals(StepMark.NOT_CHECKED, found.mark(HelpStep.INSTALL))
        assertTrue(stepAdvice(found, entry).contains("choose Add a phone"))
        assertEquals("Sign in as me", stepTitle(HelpStep.SIGN_IN, entry, found.best))
        assertEquals("Reach port 2222", stepTitle(HelpStep.REACH, entry, found.best))
    }

    @Test
    fun anOfflinePhoneFailsFirst() {
        val found = result(null, PhoneNetwork(online = false, vpn = false))
        assertEquals(HelpStep.ONLINE, found.failed)
        assertTrue(stepAdvice(found, entry).startsWith("This phone has no network."))
    }

    @Test
    fun aLocalServerCanAnswerWithoutInternetCapability() = runBlocking {
        val asked = mutableListOf<Address>()
        val local = PhoneNetwork(online = false, vpn = false)
        val help =
            ConnectionHelp(entry, { local }) { _, way, _ ->
                asked += way.address
                if (way.address == home) AddressCheck(home, null) else unreachable(tailnet)
            }
        help.run { null }
        assertEquals(listOf(home, tailnet), asked)
        val result = requireNotNull(help.result)
        assertEquals(home, result.best?.address)
        assertNull(result.failed)
        assertEquals("Every step works.", stepAdvice(result, entry))
        assertTrue(help.log.contains("phone: online"))
        assertEquals(HelpStep.ONLINE, result(unreachable(home), local).failed)
        val refused =
            AddressCheck(
                home,
                CheckStep.Reach,
                AttachResult.Unreachable(home, UnreachableKind.Refused),
            )
        assertEquals(HelpStep.REACH, result(refused, local).failed)
    }

    @Test
    fun eachFailureGetsItsOwnAdvice() {
        fun advice(check: AddressCheck) = stepAdvice(result(check), entry)
        assertTrue(
            advice(
                    AddressCheck(
                        home,
                        CheckStep.Find,
                        AttachResult.Unreachable(home, UnreachableKind.Dns),
                    )
                )
                .contains("No computer called workbench.example")
        )
        assertTrue(
            advice(
                    AddressCheck(
                        home,
                        CheckStep.Reach,
                        AttachResult.Unreachable(home, UnreachableKind.Refused),
                    )
                )
                .contains("nothing takes SSH on port 2222")
        )
        assertTrue(
            advice(
                    AddressCheck(
                        tailnet,
                        CheckStep.Reach,
                        AttachResult.Unreachable(tailnet, UnreachableKind.TimeOut),
                    )
                )
                .contains("turn on Tailscale")
        )
        assertTrue(
            advice(
                    AddressCheck(
                        home,
                        CheckStep.Identity,
                        AttachResult.NeedsPerson(
                            NeedsPersonReason.HostKeyChanged(home, "SHA256:a", "SHA256:b")
                        ),
                    )
                )
                .contains("do not connect")
        )
        assertTrue(
            advice(
                    AddressCheck(
                        home,
                        CheckStep.Install,
                        AttachResult.NotInstalled(NotInstalledReason.Missing),
                    )
                )
                .contains("not installed")
        )
        val stopped = advice(AddressCheck(home, CheckStep.Server, AttachResult.NotRunning))
        assertTrue(stopped.contains("not running"))
        assertTrue(stopped.contains("Repair server"))
        assertEquals("Every step works.", advice(AddressCheck(home, null)))
    }

    @Test
    fun theLogHoldsOutcomesAndNoFingerprints() {
        val check =
            AddressCheck(
                home,
                CheckStep.Identity,
                AttachResult.NeedsPerson(
                    NeedsPersonReason.HostKeyChanged(home, "SHA256:stored", "SHA256:offered")
                ),
            )
        val text = helpLog(result(check), listOf("app line"))
        assertTrue(text.contains("phone: online, VPN off"))
        assertTrue(text.contains("app line"))
        assertTrue(
            text.contains("check workbench.example:2222: stopped at Identity: HostKeyChanged")
        )
        assertFalse(text.contains("SHA256"))
    }

    @Test
    fun everyAddressIsCheckedAndTheFurthestIsShown() = runBlocking {
        val asked = mutableListOf<Address>()
        val help =
            ConnectionHelp(entry, { online }) { _, way, log ->
                asked += way.address
                log.line("tried ${way.address}")
                if (way.address == home) unreachable(home)
                else
                    AddressCheck(
                        tailnet,
                        CheckStep.Install,
                        AttachResult.NotInstalled(NotInstalledReason.Missing),
                    )
            }
        help.run { null }
        assertEquals(listOf(home, tailnet), asked)
        assertEquals(tailnet, help.result?.best?.address)
        assertEquals(HelpStep.INSTALL, help.result?.failed)
        assertEquals(
            listOf(
                "workbench.example port 2222 does not answer.",
                "Tailscale (100.80.1.2) answers.",
            ),
            help.result?.answers,
        )
        assertTrue(help.log.contains("tried workbench.example:2222"))
        assertTrue(help.log.contains("check workbench.example:2222: stopped at Reach: TimeOut"))
    }

    @Test
    fun anActiveHubConnectionWorksWhenEveryDirectAddressTimesOut() = runBlocking {
        val help = ConnectionHelp(entry, { online }) { _, way, _ -> unreachable(way.address) }
        help.run { hub }
        val found = requireNotNull(help.result)
        assertNull(found.failed)
        assertEquals("Connected through the hub.", stepAdvice(found, entry))
        assertEquals(2, found.answers.count { it.endsWith("does not answer.") })
        assertTrue(help.log.contains("Connected through the hub."))
        help.update(null)
        assertEquals(HelpStep.REACH, help.result?.failed)
        help.update(found.state)
        assertNull(help.result?.failed)
    }

    private val hub =
        MachineState.Connected(
            AppInfo("whaleshark-server", "3.2.1"),
            emptyList(),
            emptyList(),
            throughHub = true,
        )

    @Test
    fun aCachedKeyWarningStaysWithItsAddressWhenTheHubConnects() = runBlocking {
        val changed = NeedsPersonReason.HostKeyChanged(home, "SHA256:old", "SHA256:new")
        val help =
            ConnectionHelp(entry.copy(addresses = listOf(home)), { online }) { _, _, _ ->
                AddressCheck(home, CheckStep.Identity, AttachResult.NeedsPerson(changed))
            }
        help.run { null }
        assertEquals(HelpStep.IDENTITY, help.result?.failed)
        help.update(hub)
        val found = requireNotNull(help.result)
        assertNull(found.failed)
        assertEquals("Connected through the hub.", stepAdvice(found, entry))
        val warning = found.answers.single()
        assertTrue(warning.contains("The host key of workbench.example port 2222 changed"))
        assertTrue(warning.contains("do not connect"))
        assertFalse(warning.contains("does not answer"))
        assertTrue(help.log.contains("stopped at Identity: HostKeyChanged"))
    }

    @Test
    fun theHubShowsWhereEachDirectCheckStoppedAfterSignIn() = runBlocking {
        val help =
            ConnectionHelp(entry, { online }) { _, way, _ ->
                if (way.address == home)
                    AddressCheck(home, CheckStep.Server, AttachResult.NotRunning)
                else
                    AddressCheck(
                        tailnet,
                        CheckStep.Install,
                        AttachResult.NotInstalled(NotInstalledReason.Missing),
                    )
            }
        help.run { hub }
        val found = requireNotNull(help.result)
        assertNull(found.failed)
        assertEquals(
            listOf(
                "workbench.example port 2222 failed the server check.",
                "Tailscale (100.80.1.2) failed the installation check.",
            ),
            found.answers,
        )
        help.update(null)
        assertEquals(HelpStep.SERVER, help.result?.failed)
        help.update(hub)
        assertEquals(found.answers, help.result?.answers)
    }

    private fun unreachable(address: Address) =
        AddressCheck(
            address,
            CheckStep.Reach,
            AttachResult.Unreachable(address, UnreachableKind.TimeOut),
        )

    @Test
    fun aLearnedAddressIsShownOnlyWhenItWorks() = runBlocking {
        val own = entry.copy(addresses = listOf(home))
        val learned = Address("192.168.1.20", 22)
        var found =
            AddressCheck(
                learned,
                CheckStep.SignIn,
                AttachResult.NeedsPerson(NeedsPersonReason.AuthRejected),
            )
        val help =
            ConnectionHelp(
                own,
                { online },
                ways = { givenWays(own) + Way(learned, WayKind.Local, isLearned = true) },
            ) { _, way, _ ->
                if (way.isLearned) found else unreachable(way.address)
            }
        help.run { null }
        assertEquals(home, help.result?.best?.address)
        assertEquals(HelpStep.REACH, help.result?.failed)
        assertEquals("Local network (192.168.1.20) does not answer.", help.result?.answers?.last())

        found = AddressCheck(learned, null)
        help.run { null }
        assertEquals(learned, help.result?.best?.address)
        assertEquals(null, help.result?.failed)
        assertEquals("Local network (192.168.1.20) answers.", help.result?.answers?.last())
        assertTrue(help.log.contains("check workbench.example:2222: stopped at Reach: TimeOut"))
    }

    @Test
    fun oneAddressNeedsNoAnswerOfItsOwn() = runBlocking {
        val help =
            ConnectionHelp(entry.copy(addresses = listOf(home)), { online }) { _, way, _ ->
                AddressCheck(way.address, null)
            }
        help.run { null }
        assertEquals(emptyList<String>(), help.result?.answers)
    }
}

class ConnectionHelpShellTest : ShellFixture() {
    @Test
    fun theConnectionPageChecksEachStepAndCopiesTheLog() {
        val connectivity = app.getSystemService(ConnectivityManager::class.java)
        val capabilities = ShadowNetworkCapabilities.newInstance()
        shadowOf(capabilities).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        shadowOf(connectivity).setNetworkCapabilities(connectivity.activeNetwork, capabilities)
        app.unreachable = UnreachableKind.Refused
        openSavedMachine()
        openConnection()
        tag("check-connection").performScrollTo().performClick()
        awaitTag("connection-help")
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag("help-advice").fetchSemanticsNodes().isNotEmpty()
        }
        tag("help-advice").assertTextContains("nothing takes SSH", substring = true)
        tag("help-online").assertTextContains("Works", substring = true)
        tag("help-find").assertTextContains("Works", substring = true)
        tag("help-reach").assertTextContains("Fails here", substring = true)
        tag("help-sign_in").assertTextContains("Sign in as", substring = true)
        tag("help-connect").assertDoesNotExist()
        assertEquals(1, app.reached)
        compose.activityRule.scenario.recreate()
        awaitTag("connection-help")
        tag("help-advice").assertTextContains("nothing takes SSH", substring = true)
        assertEquals(1, app.reached)
        tag("help-copy").performClick()
        val copied =
            app.getSystemService(ClipboardManager::class.java)
                .primaryClip
                ?.getItemAt(0)
                ?.text
                .toString()
        assertTrue(copied, copied.contains("stopped at Reach: Refused"))
        assertTrue(copied.contains("phone: online"))
        app.unreachable = UnreachableKind.Dns
        tag("help-again").performClick()
        compose.waitUntil(10000) {
            compose
                .onAllNodesWithText("could be found", substring = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag("help-find").assertTextContains("Fails here", substring = true)
    }
}
