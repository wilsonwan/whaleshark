package io.github.wilsonwan.whaleshark.machines

import android.app.Application
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Log
import io.github.wilsonwan.whaleshark.BuildConfig
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.AddressCheck
import io.github.wilsonwan.whaleshark.connection.AddressProbe
import io.github.wilsonwan.whaleshark.connection.Attacher
import io.github.wilsonwan.whaleshark.connection.ComputerDoor
import io.github.wilsonwan.whaleshark.connection.ConnectionLog
import io.github.wilsonwan.whaleshark.connection.ConnectionParts
import io.github.wilsonwan.whaleshark.connection.DoorResult
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.HubWays
import io.github.wilsonwan.whaleshark.connection.KeySealer
import io.github.wilsonwan.whaleshark.connection.KnownHosts
import io.github.wilsonwan.whaleshark.connection.LearnedWays
import io.github.wilsonwan.whaleshark.connection.MachineConnections
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.OneTimeKey
import io.github.wilsonwan.whaleshark.connection.PairingResult
import io.github.wilsonwan.whaleshark.connection.PersonPrompts
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.connection.PhonePairing
import io.github.wilsonwan.whaleshark.connection.QuietLine
import io.github.wilsonwan.whaleshark.connection.SocketProbe
import io.github.wilsonwan.whaleshark.connection.SshClient
import io.github.wilsonwan.whaleshark.connection.SshlibClient
import io.github.wilsonwan.whaleshark.connection.VisualDrawing
import io.github.wilsonwan.whaleshark.connection.Way
import io.github.wilsonwan.whaleshark.connection.check
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope

private const val LOG_TAG = "Whaleshark"

data class PhoneNetwork(val online: Boolean, val vpn: Boolean)

internal val androidLog = ConnectionLog { Log.i(LOG_TAG, it) }

/** Make one per process, before its first activity starts. */
class Machines(
    application: Application,
    private val prompts: PersonPrompts,
    sealer: KeySealer = AndroidKeystoreSealer(),
    private val client: SshClient = SshlibClient(),
    private val probe: AddressProbe = SocketProbe,
    visuals: VisualDrawing? = null,
) : AutoCloseable {
    internal val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val connectivity = application.getSystemService(ConnectivityManager::class.java)
    private val vpn = VpnWatcher(connectivity)

    private val folder by lazy { application.noBackupFilesDir }
    val phoneKeys by lazy { PhoneKeys(folder, sealer, Build.MODEL) }
    val knownHosts by lazy { KnownHosts(folder) }
    val learnedWays by lazy { LearnedWays(folder) }
    private var visible = false
    internal var onVisibility: (Boolean) -> Unit = {}

    /** Runs on a system thread. */
    @Volatile internal var onNetworkChange: () -> Unit = {}
    val hubWays = HubWays()
    private val parts by lazy {
        ConnectionParts(
            client = client,
            keys = phoneKeys,
            knownHosts = knownHosts,
            prompts = prompts,
            vpn = vpn,
            log = androidLog,
            appVersion = BuildConfig.VERSION_NAME,
            visuals = visuals,
            phoneName = Build.MODEL,
            hubWays = hubWays,
            learnedWays = learnedWays,
        )
    }
    private val engine = lazy {
        MachineConnections(scope, parts, android.os.SystemClock::elapsedRealtime).also {
            if (visible) it.appVisible()
        }
    }
    val connections by engine

    private val network = DefaultNetworkWatcher(connectivity, ::networkChanged)
    private val carrying = CarryingNetworkWatcher(connectivity, vpn, ::networkChanged)
    private val visibility =
        VisibilityWatcher(application, { setVisible(true) }, { setVisible(false) })

    private fun networkChanged() {
        if (engine.isInitialized()) connections.networkChanged()
        onNetworkChange()
    }

    private fun setVisible(value: Boolean) {
        visible = value
        if (engine.isInitialized()) {
            if (value) connections.appVisible() else connections.appHidden()
        }
        onVisibility(value)
    }

    /** A connection that costs nothing while it is quiet, with only [features]. */
    fun quietLine(features: List<String>) = QuietLine(parts, features)

    /** Checks each step to the address of [way], telling [log] what it does. */
    suspend fun check(entry: MachineEntry, way: Way, log: ConnectionLog): AddressCheck =
        coroutineScope {
            Attacher(this, client, phoneKeys, knownHosts, prompts, log, BuildConfig.VERSION_NAME)
                .check(entry, way.address, probe, way.isLearned)
        }

    /** Asks with the one-time key of a scanned code. See [PhonePairing.ask]. */
    suspend fun askToLetIn(
        user: String,
        pins: Map<Address, HostKey>,
        once: OneTimeKey,
        waiting: (String) -> Unit,
    ): PairingResult = PhonePairing(client, phoneKeys, Build.MODEL).ask(user, pins, once, waiting)

    /** Tries this phone's key where the host keys are known. See [ComputerDoor.knock]. */
    suspend fun knock(user: String, pins: Map<Address, HostKey>): DoorResult =
        ComputerDoor(client, phoneKeys).knock(user, pins)

    /** As [knock], at the server [computer] that the hub leads to. */
    suspend fun knockThroughHub(
        computer: String,
        user: String,
        pin: Pair<Address, HostKey>,
    ): DoorResult = ComputerDoor(hubWays.client(computer), phoneKeys).knock(user, mapOf(pin))

    /** Whether this phone has a network that reaches the internet, and whether a VPN is on. */
    fun network(): PhoneNetwork {
        val capabilities = connectivity.activeNetwork?.let(connectivity::getNetworkCapabilities)
        return PhoneNetwork(
            capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true,
            vpn.active(),
        )
    }

    override fun close() {
        visibility.close()
        network.close()
        carrying.close()
        vpn.close()
        scope.cancel()
    }
}
