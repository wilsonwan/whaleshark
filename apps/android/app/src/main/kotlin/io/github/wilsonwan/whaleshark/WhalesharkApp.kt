package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import android.os.Build
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.KnownHosts
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineConnections
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.machines.Machines
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal const val LAN_REFUSED =
    "Whaleshark may not reach your local network. Allow it in the app's settings, or use the machine's tailnet address."
internal const val DAMAGED = "The saved machines could not be read."

open class WhalesharkApp : Application() {
    internal lateinit var shell: Shell
    private lateinit var machines: Machines

    internal open fun createMachines(prompts: PromptQueue) = Machines(this, prompts)

    override fun onCreate() {
        super.onCreate()
        val prompts = PromptQueue()
        machines = createMachines(prompts)
        shell =
            Shell(
                prompts,
                machines.connections,
                machines.phoneKeys,
                machines.knownHosts,
                SavedMachines(noBackupFilesDir, machines.knownHosts),
            ) {
                Build.VERSION.SDK_INT < 37 ||
                    checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) ==
                        PackageManager.PERMISSION_GRANTED
            }
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).launch { shell.load() }
    }

    override fun onTerminate() {
        machines.close()
        super.onTerminate()
    }
}

internal data class Machine(val entry: MachineEntry, val connection: MachineConnection?)

internal class Shell(
    val prompts: PromptQueue,
    private val connections: MachineConnections,
    val keys: PhoneKeys,
    private val known: KnownHosts,
    private val file: SavedMachines,
    private val allowed: () -> Boolean,
) {
    var pendingPermission: String? = null
    val machines = MutableStateFlow<List<Machine>?>(null)
    val message = MutableStateFlow<String?>(null)
    private val changes = Mutex()
    private val entries
        get() = machines.value.orEmpty().map { it.entry }

    suspend fun load() = changes.withLock {
        val saved =
            withContext(Dispatchers.IO) {
                try {
                    file.read()
                } catch (_: Exception) {
                    Saved(emptyList(), true)
                }
            }
        if (saved.damaged) message.value = DAMAGED
        publish(saved.entries)
    }

    private fun publish(all: List<MachineEntry>) {
        val permission = allowed()
        connections.update(all.mapNotNull { it.reachable(Build.VERSION.SDK_INT, permission) })
        machines.value =
            all.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name }).map {
                Machine(it, connections.get(it.id))
            }
    }

    fun refreshPermission() {
        if (machines.value != null) publish(entries)
    }

    fun needsPermission(entry: MachineEntry) =
        entry.needsPermission(Build.VERSION.SDK_INT, allowed())

    fun connect(id: String) {
        refreshPermission()
        connections.get(id)?.connect()
    }

    suspend fun pins(entry: MachineEntry) =
        withContext(Dispatchers.IO) {
            entry.addresses
                .mapNotNull { address -> known.find(entry.id, address)?.let { address to it } }
                .toMap()
        }

    suspend fun forget(id: String, address: Address) =
        withContext(Dispatchers.IO) {
            changes.withLock { known.forget(id, address) }
        }

    suspend fun save(
        old: MachineEntry?,
        form: Form?,
        pins: Map<Address, HostKey> = emptyMap(),
    ): MachineEntry? =
        withContext(NonCancellable + Dispatchers.Main.immediate) {
            changes.withLock {
                val other = entries.filterNot { it == old }
                require(old == null || old in entries)
                val next = form?.entry(old?.id ?: UUID.randomUUID().toString())
                val updated = other + listOfNotNull(next)
                withContext(Dispatchers.IO) { file.write(updated, next, pins) }
                publish(updated)
                if (old != null) {
                    val removed =
                        old.addresses.filter { a -> next?.addresses.orEmpty().none { a.same(it) } }
                    try {
                        withContext(Dispatchers.IO) {
                            for (address in removed) known.forget(old.id, address)
                        }
                    } catch (_: Exception) {
                        message.value = "Some host keys could not be removed."
                    }
                }
                next
            }
        }
}
