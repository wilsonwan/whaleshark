package io.github.wilsonwan.whaleshark.machines

import android.app.Application
import android.net.ConnectivityManager
import android.net.ConnectivityManager.NetworkCallback
import android.net.NetworkCapabilities
import android.util.Log
import androidx.activity.ComponentActivity
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.AttachLimits
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.HostKeyQuestion
import io.github.wilsonwan.whaleshark.connection.KeySealer
import io.github.wilsonwan.whaleshark.connection.LetInQuestion
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.PersonPrompts
import io.github.wilsonwan.whaleshark.connection.SignInNotice
import io.github.wilsonwan.whaleshark.connection.SignInQuestion
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import org.robolectric.shadows.ShadowNetwork

private const val WAIT_SECONDS = 30

class WatchedApplication : Application() {
    var lifecycleCallbacks = 0
        private set

    override fun registerActivityLifecycleCallbacks(callback: ActivityLifecycleCallbacks?) {
        super.registerActivityLifecycleCallbacks(callback)
        lifecycleCallbacks++
    }

    override fun unregisterActivityLifecycleCallbacks(callback: ActivityLifecycleCallbacks?) {
        super.unregisterActivityLifecycleCallbacks(callback)
        lifecycleCallbacks--
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = WatchedApplication::class)
class MachinesTest {
    private val application = RuntimeEnvironment.getApplication() as WatchedApplication
    private val connectivity = application.getSystemService(ConnectivityManager::class.java)
    private val closing = mutableListOf<AutoCloseable>()

    @After
    fun closeAll() {
        closing.reversed().forEach { it.close() }
    }

    private fun <T : AutoCloseable> T.closedAfter() = also { closing.add(it) }

    private fun callbacks(): Set<NetworkCallback> = shadowOf(connectivity).networkCallbacks

    private fun machines() = Machines(application, NoPerson, PlainSealer)

    @Test
    fun theKeyAndTheHostKeysAreFilesInTheNoBackupFolder() {
        val machines = machines().closedAfter()
        val line = machines.phoneKeys.getOrMake().openSshLine
        assertTrue(line, line.startsWith("ssh-ed25519 "))
        machines.knownHosts.trust("m", Address("10.0.0.2", 22), HostKey("t", byteArrayOf(1)))
        assertEquals(
            setOf("phone-key.pub", "phone-key.sealed", "known-hosts.json"),
            application.noBackupFilesDir.list()?.toSet(),
        )
    }

    @Test
    fun closingStopsWatchingAndEndsAnAttemptThatIsRunning() = runBlocking {
        val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).closedAfter()
        val address = Address(server.inetAddress.hostAddress!!, server.localPort)
        val machines = machines()
        assertEquals(3, callbacks().size)
        assertEquals(1, application.lifecycleCallbacks)
        machines.connections.update(listOf(MachineEntry("m", "workstation", "me", listOf(address))))
        Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val machine = machines.connections.get("m")!!
        assertEquals(MachineState.Connecting(person = false), machine.state.firstOtherThanIdle())

        server.soTimeout = TimeUnit.SECONDS.toMillis(WAIT_SECONDS.toLong()).toInt()
        val accepted = server.accept().closedAfter()
        accepted.soTimeout = AttachLimits().connect.inWholeMilliseconds.toInt() / 2
        machines.close()
        accepted.getInputStream().readAllBytes()

        assertEquals(emptySet<NetworkCallback>(), callbacks())
        assertEquals(0, application.lifecycleCallbacks)
    }

    @Test
    fun theDefaultNetworkIsWatchedUntilTheWatcherIsClosed() {
        var changes = 0
        val watcher = DefaultNetworkWatcher(connectivity) { changes++ }
        val callback = callbacks().single()
        val wifi = ShadowNetwork.newInstance(1)
        callback.onAvailable(wifi)
        assertEquals(0, changes)
        callback.onLost(wifi)
        callback.onAvailable(wifi)
        assertEquals(1, changes)
        watcher.close()
        assertEquals(emptySet<NetworkCallback>(), callbacks())
    }

    @Test
    fun aNetworkBackUnderAVpnIsAChangeUntilTheWatcherIsClosed() {
        var changes = 0
        var vpn = true
        val watcher = CarryingNetworkWatcher(connectivity, { vpn }) { changes++ }
        val callback = callbacks().single()
        val wifi = ShadowNetwork.newInstance(1)
        callback.onAvailable(wifi)
        assertEquals(0, changes)
        callback.onLost(wifi)
        callback.onAvailable(wifi)
        assertEquals(1, changes)
        vpn = false
        callback.onLost(wifi)
        callback.onAvailable(wifi)
        assertEquals(1, changes)
        watcher.close()
        assertEquals(emptySet<NetworkCallback>(), callbacks())
    }

    @Test
    fun theNetworksUnderAVpnAreNoVpn() {
        assertTrue(carryingNetwork.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN))
        assertTrue(carryingNetwork.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
    }

    @Test
    fun aVpnIsActiveWhileThePhoneHasAnyVpnNetwork() {
        val vpn = VpnWatcher(connectivity)
        val callback = callbacks().single()
        val first = ShadowNetwork.newInstance(1)
        val second = ShadowNetwork.newInstance(2)
        assertFalse(vpn.active())
        callback.onAvailable(first)
        callback.onAvailable(second)
        callback.onLost(first)
        assertTrue(vpn.active())
        callback.onLost(second)
        assertFalse(vpn.active())
        vpn.close()
        assertEquals(emptySet<NetworkCallback>(), callbacks())
    }

    @Test
    fun theVpnRequestMatchesVpnNetworksOnly() {
        assertTrue(anyVpn.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
        assertFalse(anyVpn.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN))
        assertFalse(anyVpn.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
    }

    @Test
    fun theVpnRequestMatchesAVpnThatLeavesThisAppOut() {
        assertFalse(anyVpn.toString(), anyVpn.toString().contains("Uid"))
    }

    @Test
    fun theAppStaysVisibleWhileAnActivityIsMadeAgain() {
        val calls = mutableListOf<String>()
        VisibilityWatcher(application, { calls.add("visible") }, { calls.add("hidden") }).use {
            val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup()
            assertEquals(listOf("visible"), calls)
            activity.recreate()
            assertEquals(listOf("visible"), calls)
            activity.stop()
            assertEquals(listOf("visible", "hidden"), calls)
            activity.start()
        }
        calls.clear()
        Robolectric.buildActivity(ComponentActivity::class.java).setup()
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun logLinesGoToTheAndroidLog() {
        androidLog.line("workstation 10.0.0.2:22: connected")
        val line = ShadowLog.getLogsForTag("Whaleshark").single()
        assertEquals(Log.INFO, line.type)
        assertEquals("workstation 10.0.0.2:22: connected", line.msg)
    }
}

private suspend fun Flow<MachineState>.firstOtherThanIdle() =
    withTimeout(WAIT_SECONDS.seconds) { first { it != MachineState.Idle } }

private object NoPerson : PersonPrompts {
    override suspend fun trustHostKey(question: HostKeyQuestion) = throw AssertionError("asked")

    override suspend fun answer(question: SignInQuestion) = throw AssertionError("asked")

    override suspend fun letIn(question: LetInQuestion) = throw AssertionError("asked")

    override fun notice(notice: SignInNotice) = throw AssertionError("asked")
}

private object PlainSealer : KeySealer {
    override fun seal(plain: ByteArray) = plain.copyOf()

    override fun open(sealed: ByteArray) = sealed.copyOf()

    override fun discard() = Unit
}
