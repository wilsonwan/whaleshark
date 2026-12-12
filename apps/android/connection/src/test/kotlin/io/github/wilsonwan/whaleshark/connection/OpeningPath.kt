package io.github.wilsonwan.whaleshark.connection

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin

enum class OpeningPath {
    Attach,
    Setup;

    suspend fun open(
        phone: AttachFixture,
        address: Address,
        person: Boolean = false,
        limits: AttachLimits = AttachLimits(),
    ): AttachResult.Failure? {
        if (this == Attach) {
            when (val result = phone.attach(address, person, limits)) {
                is AttachResult.Attached -> {
                    result.carrier.close()
                    result.carrier.awaitEnd()
                    return null
                }
                is AttachResult.Failure -> return result
            }
        }
        val job = SupervisorJob(phone.scopeJob)
        val scope = CoroutineScope(phone.scope.coroutineContext + job)
        try {
            val machine = MachineConnection(phone.entry(address), phone.parts(limits), scope)
            return when (val result = machine.withSetup(person) {}) {
                is SetupResult.Completed -> null
                is SetupResult.Failed -> result.failure
                else -> error("Unexpected result: $result")
            }
        } finally {
            job.cancelAndJoin()
        }
    }
}
