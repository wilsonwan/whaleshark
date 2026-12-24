package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppErrors
import io.github.wilsonwan.whaleshark.protocol.AppOperation
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.AppStep
import io.github.wilsonwan.whaleshark.protocol.AppWork

/** Measures one attempt to connect, over all the addresses it tries and the way through the hub. */
internal class Connecting(private val record: AppRecord) {
    private val whole = record.start(AppOperation.CONNECT)
    private var current: AppStep? = null
    private var step: AppWork? = null
    private var error: String? = null

    var throughHub = false

    /** Ends the step before it. Another address to try goes on with the same step. */
    fun enter(next: AppStep) {
        error = null
        if (next == current) return
        step?.end()
        current = next
        step = record.start(AppOperation.STEP, of = whole, step = next)
    }

    fun stepDone() {
        step?.end()
    }

    /** Says more exactly than the outcome of the attempt why the step failed. */
    fun fail(cause: String) {
        error = cause
    }

    fun end(cause: String? = null) {
        step?.end(error ?: cause)
        whole.end(error ?: cause, throughHub)
    }
}

internal fun AttachResult.Failure.recorded(): String =
    when (this) {
        is AttachResult.NeedsPerson ->
            when (reason) {
                is NeedsPersonReason.HostKeyUnknown,
                is NeedsPersonReason.HostKeyChanged -> AppErrors.HOST_KEY
                NeedsPersonReason.SignInNeeded,
                NeedsPersonReason.AuthRejected,
                NeedsPersonReason.KeyNotKnown,
                NeedsPersonReason.KeyUnreadable -> AppErrors.SIGN_IN_FAILED
            }
        is AttachResult.NotInstalled -> AppErrors.NOT_INSTALLED
        AttachResult.NotRunning -> AppErrors.NOT_RUNNING
        is AttachResult.Unreachable ->
            if (kind == UnreachableKind.TimeOut) AppErrors.TIMEOUT else AppErrors.CONNECTION_FAILED
        is AttachResult.Failed -> AppErrors.CONNECTION_FAILED
    }
