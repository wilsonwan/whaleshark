package io.github.wilsonwan.whaleshark.machines

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import io.github.wilsonwan.whaleshark.connection.Vpn
import java.util.concurrent.ConcurrentHashMap

/**
 * Calls [changed] when the default network is another one than the last, or is back after it was
 * lost. The first one is no change.
 */
internal class DefaultNetworkChanges<N : Any>(private val changed: () -> Unit) {
    private var last: N? = null
    private var lost = false

    @Synchronized
    fun available(network: N) {
        val isChange = last != null && (lost || network != last)
        last = network
        lost = false
        if (isChange) changed()
    }

    @Synchronized
    fun lost() {
        lost = true
    }
}

/** Watches the app's default network until it is closed. [changed] runs on a system thread. */
internal class DefaultNetworkWatcher(
    private val connectivity: ConnectivityManager,
    changed: () -> Unit,
) : AutoCloseable {
    private val changes = DefaultNetworkChanges<Network>(changed)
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

internal val anyVpn: NetworkRequest =
    NetworkRequest.Builder()
        .addTransportType(NetworkCapabilities.TRANSPORT_VPN)
        .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        .build()

/**
 * Every VPN network of the phone, until it is closed. The default network shows a VPN only to the
 * apps it covers, and a VPN can leave this app out.
 */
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
