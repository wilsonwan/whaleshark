package io.github.wilsonwan.whaleshark.machines

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import io.github.wilsonwan.whaleshark.connection.Vpn
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged

/** With [online] false the first network is a change too. */
internal class DefaultNetworkChanges<N : Any>(
    online: Boolean,
    private val changed: () -> Unit,
) {
    private var last: N? = null
    private var lost = !online

    @Synchronized
    fun available(network: N) {
        val isChange = lost || (last != null && network != last)
        last = network
        lost = false
        if (isChange) changed()
    }

    @Synchronized
    fun lost() {
        lost = true
    }
}

/** [changed] runs on a system thread. */
internal class DefaultNetworkWatcher(
    private val connectivity: ConnectivityManager,
    changed: () -> Unit,
) : AutoCloseable {
    private val changes =
        DefaultNetworkChanges<Network>(connectivity.activeNetwork != null, changed)
    private val callback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = changes.available(network)

            override fun onLost(network: Network) = changes.lost()
        }

    init {
        connectivity.registerDefaultNetworkCallback(callback)
    }

    override fun close() = connectivity.unregisterNetworkCallback(callback)
}

/**
 * The networks that a VPN sends through. The VPN itself stays the default network while they come
 * and go, so [DefaultNetworkChanges] hears nothing of them.
 */
internal class CarryingNetworks<N : Any>(
    online: Boolean,
    private val changed: () -> Unit,
) {
    private val present = mutableSetOf<N>()
    private var lost = !online

    @Synchronized
    fun available(network: N) {
        present += network
        if (lost) changed()
        lost = false
    }

    @Synchronized
    fun lost(network: N) {
        if (!present.remove(network)) return
        if (present.isEmpty()) lost = true else changed()
    }
}

internal val carryingNetwork: NetworkRequest =
    NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()

/** [changed] runs on a system thread, and only while [vpn] is active. */
internal class CarryingNetworkWatcher(
    private val connectivity: ConnectivityManager,
    vpn: Vpn,
    changed: () -> Unit,
) : AutoCloseable {
    private val networks =
        CarryingNetworks<Network>(connectivity.activeNetwork != null) {
            if (vpn.active()) changed()
        }
    private val callback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = networks.available(network)

            override fun onLost(network: Network) = networks.lost(network)
        }

    init {
        connectivity.registerNetworkCallback(carryingNetwork, callback)
    }

    override fun close() = connectivity.unregisterNetworkCallback(callback)
}

private val NetworkCapabilities.isCostly
    get() =
        hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
            !hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)

/** Whether the phone is on mobile data or a network that counts what is used, now and later. */
internal fun ConnectivityManager.costly(): Flow<Boolean> = callbackFlow {
    val callback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(
                network: Network,
                capabilities: NetworkCapabilities,
            ) {
                trySend(capabilities.isCostly)
            }
        }
    trySend(getNetworkCapabilities(activeNetwork)?.isCostly == true)
    registerDefaultNetworkCallback(callback)
    awaitClose { unregisterNetworkCallback(callback) }
}
    .conflate()
    .distinctUntilChanged()

internal val anyVpn: NetworkRequest =
    NetworkRequest.Builder()
        .addTransportType(NetworkCapabilities.TRANSPORT_VPN)
        .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        .setIncludeOtherUidNetworks(true)
        .build()

/** The default network shows a VPN only to the apps it covers, and a VPN can leave this app out. */
internal class VpnWatcher(private val connectivity: ConnectivityManager) : Vpn, AutoCloseable {
    private val networks = ConcurrentHashMap.newKeySet<Network>()
    private val callback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                networks.add(network)
            }

            override fun onLost(network: Network) {
                networks.remove(network)
            }
        }

    init {
        connectivity.registerNetworkCallback(anyVpn, callback)
    }

    override fun active() = networks.isNotEmpty()

    override fun close() = connectivity.unregisterNetworkCallback(callback)
}
