package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext

/** The steps from this phone to the server on a computer, in the order they are checked. */
enum class CheckStep {
    Find,
    Reach,
    Identity,
    SignIn,
    Install,
    Server,
}

/**
 * How far a check of one address got. [failed] is the step that went wrong, or null when every step
 * passed. [failure] says how it went wrong, when [Attacher] said so.
 */
data class AddressCheck(
    val address: Address,
    val failed: CheckStep?,
    val failure: AttachResult.Failure? = null,
) {
    val passed: Int
        get() = failed?.ordinal ?: CheckStep.entries.size
}

/** Looks up a host and opens TCP to an address, apart from SSH, to tell those steps apart. */
interface AddressProbe {
    /** Null when the name was found. */
    suspend fun find(host: String): UnreachableKind?

    /** Null when something accepted the connection. */
    suspend fun reach(address: Address): UnreachableKind?
}

object SocketProbe : AddressProbe {
    /** As long as [AttachLimits.connect] gives TCP and the key exchange together. */
    private const val TIMEOUT = 15_000

    override suspend fun find(host: String): UnreachableKind? =
        runInterruptible(Dispatchers.IO) {
            try {
                InetAddress.getAllByName(host)
                null
            } catch (_: UnknownHostException) {
                UnreachableKind.Dns
            }
        }

    override suspend fun reach(address: Address): UnreachableKind? =
        runInterruptible(Dispatchers.IO) {
            try {
                Socket().use { it.connect(InetSocketAddress(address.host, address.port), TIMEOUT) }
                null
            } catch (_: UnknownHostException) {
                UnreachableKind.Dns
            } catch (_: ConnectException) {
                UnreachableKind.Refused
            } catch (_: SocketTimeoutException) {
                UnreachableKind.TimeOut
            } catch (_: NoRouteToHostException) {
                UnreachableKind.Unreachable
            } catch (_: IOException) {
                UnreachableKind.Unreachable
            }
        }
}

/**
 * Goes through each step to [address] as the person asked for it, so a host key may be asked about.
 * Where [isLearned] says that the server told the address, nobody is asked anything. Closes what it
 * opened before it returns.
 */
suspend fun Attacher.check(
    entry: MachineEntry,
    address: Address,
    probe: AddressProbe = SocketProbe,
    isLearned: Boolean = false,
): AddressCheck {
    fun unreachable(step: CheckStep, kind: UnreachableKind) =
        AddressCheck(address, step, AttachResult.Unreachable(address, kind))
    probe.find(address.host)?.let {
        return unreachable(CheckStep.Find, it)
    }
    probe.reach(address)?.let {
        return unreachable(if (it == UnreachableKind.Dns) CheckStep.Find else CheckStep.Reach, it)
    }
    return try {
        checkSignedIn(entry, address, isLearned)
    } finally {
        forgetSignIn()
    }
}

private suspend fun Attacher.checkSignedIn(
    entry: MachineEntry,
    address: Address,
    isLearned: Boolean,
): AddressCheck {
    val road = road(isLearned)
    when (val login = signIn(entry, address, person = !isLearned, road = road)) {
        is Login.Refused -> return AddressCheck(address, login.failure.step(), login.failure)
        is Login.Ready -> withContext(NonCancellable) { login.connection.close() }
    }
    return when (
        val result = attachVerified(entry, address, person = !isLearned, road = road).result
    ) {
        is AttachResult.Attached -> {
            result.carrier.close()
            withContext(NonCancellable) { result.carrier.awaitEnd() }
            AddressCheck(address, null)
        }
        is AttachResult.Failure ->
            AddressCheck(
                address,
                if (result is AttachResult.Failed) CheckStep.Server else result.step(),
                result,
            )
    }
}

private fun AttachResult.Failure.step(): CheckStep =
    when (this) {
        is AttachResult.Unreachable ->
            if (kind == UnreachableKind.Dns) CheckStep.Find else CheckStep.Reach
        is AttachResult.NeedsPerson ->
            when (reason) {
                is NeedsPersonReason.HostKeyUnknown,
                is NeedsPersonReason.HostKeyChanged -> CheckStep.Identity
                else -> CheckStep.SignIn
            }
        is AttachResult.NotInstalled -> CheckStep.Install
        AttachResult.NotRunning -> CheckStep.Server
        is AttachResult.Failed -> CheckStep.Identity
    }
