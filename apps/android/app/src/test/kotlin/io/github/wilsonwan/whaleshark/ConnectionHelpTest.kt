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
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.connection.UnreachableKind
import io.github.wilsonwan.whaleshark.machines.PhoneNetwork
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
        HelpResult(network, check, emptyList(), null)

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
        assertTrue(
            advice(AddressCheck(home, CheckStep.Server, AttachResult.NotRunning))
                .contains("not running")
        )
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
    fun theCheckStopsAtTheFirstAddressThatWorksAndShowsTheFurthest() = runBlocking {
        val asked = mutableListOf<Address>()
        val help =
            ConnectionHelp(entry, { online }) { _, address, log ->
                asked += address
                log.line("tried $address")
                if (address == home)
                    AddressCheck(
                        home,
                        CheckStep.Reach,
                        AttachResult.Unreachable(home, UnreachableKind.TimeOut),
                    )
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
        assertTrue(help.log.contains("tried workbench.example:2222"))
        assertTrue(help.log.contains("check workbench.example:2222: stopped at Reach: TimeOut"))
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
