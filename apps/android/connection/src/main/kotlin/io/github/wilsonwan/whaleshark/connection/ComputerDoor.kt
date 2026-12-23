package io.github.wilsonwan.whaleshark.connection

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

private const val AT_ONCE = 8

enum class DoorResult {
    /** The phone's own key works there. */
    OPEN,
    /** The computer has the host key, and does not take the phone's key. */
    CLOSED,
    /** Something answered, with another host key. The phone's key was not offered to it. */
    OTHER_KEY,
    UNREACHABLE,
    KEY_UNREADABLE,
}

/** Tries whether this phone's key gets in at a computer whose host key it knows, asking nobody. */
class ComputerDoor(
    client: SshClient,
    private val keys: PhoneKeys,
    limits: AttachLimits = AttachLimits(),
) {
    private val signIn = KeySignIn(client, limits)
    private val room = Semaphore(AT_ONCE)

    /** The best answer of all the addresses in [pins], or the first that is [DoorResult.OPEN]. */
    suspend fun knock(user: String, pins: Map<Address, HostKey>): DoorResult {
        val phone =
            try {
                withContext(Dispatchers.IO) { keys.getOrMake() }
            } catch (_: KeyUnreadableException) {
                return DoorResult.KEY_UNREADABLE
            }
        return coroutineScope {
            val waiting =
                pins.mapTo(mutableListOf()) { (address, pin) ->
                    async { room.withPermit { at(address, pin, user, phone) } }
                }
            var best = DoorResult.UNREACHABLE
            while (waiting.isNotEmpty()) {
                val (done, result) =
                    select {
                        for (one in waiting) one.onAwait { one to it }
                    }
                waiting -= done
                if (result < best) best = result
                if (best == DoorResult.OPEN) coroutineContext.cancelChildren()
                if (best == DoorResult.OPEN) break
            }
            best
        }
    }

    private suspend fun at(
        address: Address,
        pin: HostKey,
        user: String,
        phone: PhoneKey,
    ): DoorResult =
        when (val signed = signIn.with(address, pin, user, PhoneKeyHandler(keys, phone))) {
            is Signed.In -> {
                withContext(NonCancellable) { signed.connection.close() }
                DoorResult.OPEN
            }
            Signed.Rejected -> DoorResult.CLOSED
            Signed.OtherKey -> DoorResult.OTHER_KEY
            is Signed.Unreachable,
            Signed.Failed -> DoorResult.UNREACHABLE
        }
}
