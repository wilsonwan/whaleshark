package io.github.wilsonwan.whaleshark.machines

import android.app.Application
import android.net.ConnectivityManager
import android.os.Build
import android.util.Log
import io.github.wilsonwan.whaleshark.BuildConfig
import io.github.wilsonwan.whaleshark.connection.ConnectionLog
import io.github.wilsonwan.whaleshark.connection.ConnectionParts
import io.github.wilsonwan.whaleshark.connection.KeySealer
import io.github.wilsonwan.whaleshark.connection.KnownHosts
import io.github.wilsonwan.whaleshark.connection.MachineConnections
import io.github.wilsonwan.whaleshark.connection.PersonPrompts
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.connection.SshClient
import io.github.wilsonwan.whaleshark.connection.SshlibClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

private const val LOG_TAG = "Whaleshark"

internal val androidLog = ConnectionLog { Log.i(LOG_TAG, it) }

/** Make one per process, before its first activity starts. */
class Machines(
    application: Application,
    prompts: PersonPrompts,
    sealer: KeySealer = AndroidKeystoreSealer(),
    client: SshClient = SshlibClient(),
) : AutoCloseable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val connectivity = application.getSystemService(ConnectivityManager::class.java)
    private val vpn = VpnWatcher(connectivity)

    val phoneKeys = PhoneKeys(application.noBackupFilesDir, sealer, Build.MODEL)
    val knownHosts = KnownHosts(application.noBackupFilesDir)
    val connections =
        MachineConnections(
            scope,
            ConnectionParts(
                client = client,
                keys = phoneKeys,
                knownHosts = knownHosts,
                prompts = prompts,
                vpn = vpn,
                log = androidLog,
                appVersion = BuildConfig.VERSION_NAME,
            ),
        )

    private val network = DefaultNetworkWatcher(connectivity, connections::networkChanged)
    private val visibility =
        VisibilityWatcher(application, connections::appVisible, connections::appHidden)

    override fun close() {
        visibility.close()
        network.close()
        vpn.close()
        scope.cancel()
    }
}
