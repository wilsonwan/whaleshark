package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.TitleApi
import io.github.wilsonwan.whaleshark.protocol.TitleEndpoint
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CancellationException

internal fun removedKeyNotice(kind: String) =
    if (kind == "anthropic")
        "Changing the connection deleted the saved key. Add a key to use Anthropic."
    else "Changing the connection deleted the saved key. Add it again if your provider needs one."

internal const val CONNECTION_CHANGED = "The connection changed. Reopen the form."
private const val PARTIAL =
    "The connection was saved, but the key was not. Reopen the connection and add the key again."
private const val CHECK_FAILED = "Could not check the model API."

private val invalidModelCharacter = Regex("[\\p{Z}\\p{Cc}\\p{Cs}\uFEFF]")

internal enum class KeyChange {
    ENTER,
    REMOVE,
}

internal enum class Confirmation {
    CHANGE,
    DELETE,
}

internal fun TextFieldState.eraseKey() {
    clearText()
    undoState.clearHistory()
}

internal class TitleConnection(private val sessions: MachineSessions, saved: TitleApi?) {
    private val connection = sessions.connection
    val reconnected
        get() = connection == null || sessions.connection !== connection

    private var kind by mutableStateOf(saved?.kind ?: "openai")
    val addressField = TextFieldState(saved?.address.orEmpty())
    val endpoint
        get() = TitleEndpoint(kind, addressField.text.toString())

    val modelField = TextFieldState(saved?.model.orEmpty())
    val model
        get() = modelField.text.toString()

    val openedWithConnection = saved != null
    var models by mutableStateOf<List<String>?>(null)
        private set

    var checkFailed by mutableStateOf(false)
        private set

    var checking by mutableStateOf(false)
        private set

    var saving by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var confirm by mutableStateOf<Confirmation?>(null)
    var action by mutableStateOf<KeyChange?>(null)
        private set

    val busy
        get() = checking || saving

    val validModel
        get() = model.length in 1..256 && !invalidModelCharacter.containsMatchIn(model)

    fun invalidateCheck() {
        checkFailed = false
        failure = null
        models = null
    }

    fun changeKey(next: KeyChange?, field: TextFieldState) {
        field.eraseKey()
        action = next
        invalidateCheck()
    }

    fun changeEndpoint(next: TitleEndpoint, field: TextFieldState) {
        if (next == endpoint) return
        kind = next.kind
        if (next.address != endpoint.address) addressField.setTextAndPlaceCursorAtEnd(next.address)
        changeKey(null, field)
    }

    private fun validKey(field: TextFieldState): Boolean {
        if (action != KeyChange.ENTER) return true
        val key = field.text.trim()
        if (key.length in 1..1024 && key.all { it in '!'..'~' }) return true
        failure = "Use 1 to 1,024 printable ASCII characters without spaces."
        return false
    }

    suspend fun check(field: TextFieldState) {
        if (busy || !validKey(field) || connection == null) return
        invalidateCheck()
        checking = true
        val key = if (action == KeyChange.ENTER) field.text.toString().trim() else null
        try {
            when (
                val result =
                    sessions.actions.write(connection) {
                        checkTitleConnection(endpoint, key, action == KeyChange.REMOVE)
                    }
            ) {
                null -> failure = CONNECTION_CHANGED
                is SessionResult.Failure -> failure = result.message
                is SessionResult.Success -> {
                    if (key != null && result.value.any { key in it }) failure = CHECK_FAILED
                    else models = result.value.distinct()
                }
            }
        } finally {
            checkFailed = failure != null
            checking = false
        }
    }

    suspend fun save(
        saved: TitleApi?,
        keySet: Boolean,
        field: TextFieldState,
        refresh: () -> Unit,
        interrupted: (String) -> Unit,
        close: () -> Unit,
    ) {
        val remove = confirm == Confirmation.DELETE
        if (busy || connection == null || !remove && !validKey(field)) return
        val changed = endpoint != saved?.endpoint
        val confirmed = confirm == Confirmation.CHANGE
        confirm = null
        saving = true
        failure = null
        checkFailed = false
        try {
            if (!remove && changed && saved != null && !confirmed) {
                if (keySet) {
                    confirm = Confirmation.CHANGE
                    return
                }
                val latest = sessions.actions.titleApi(connection)
                if (latest !is SessionResult.Success) {
                    failure = "Could not check whether a key is set. Try again."
                    return
                }
                if (latest.value.keySet) {
                    confirm = Confirmation.CHANGE
                    return
                }
            }
            if (reconnected || sessions.serverSettings.current?.titleApi != saved) {
                failure = CONNECTION_CHANGED
                return
            }
            val api = TitleApi(endpoint.kind, endpoint.address, model)
            val updating = remove || api != saved
            if (updating) {
                val change =
                    if (remove) SettingsChange(clearTitleApi = true)
                    else SettingsChange(titleApi = api)
                val result =
                    try {
                        sessions.actions.write(connection) { changeSettings(change) }
                    } catch (cancelled: CancellationException) {
                        val message =
                            when {
                                !remove &&
                                    sessions.serverSettings.current?.titleApi == api &&
                                    action != null -> PARTIAL
                                action != null && !remove ->
                                    "Could not confirm the connection change. No separate key request was sent."
                                else ->
                                    "Could not confirm the connection change. Check the saved settings."
                            }
                        interrupted(message)
                        throw cancelled
                    }
                if (result !is SessionResult.Success) {
                    failure =
                        when {
                            result == null -> CONNECTION_CHANGED
                            result is SessionResult.Failure && !result.replyLost -> {
                                val key = field.text.trim()
                                if (key.isNotEmpty() && key in result.message)
                                    "Could not save the connection."
                                else result.message
                            }
                            else ->
                                "Could not confirm the connection change. No separate key request was sent. Check the connection before trying again."
                        }
                    return
                }
                sessions.serverSettings.removedTitleKey = api.endpoint.takeIf { confirmed }
            }
            if (!remove && action != null) {
                val enter = action == KeyChange.ENTER
                val key = if (enter) field.text.toString().trim() else null
                changeKey(null, field)
                val uncertain =
                    (if (updating) "The connection was saved. " else "") +
                        "Could not confirm the key change. Reopen the connection to check."
                val result =
                    try {
                        sessions.actions.write(connection) {
                            if (
                                sessions.serverSettings.current?.titleApi != api ||
                                    enter && key.isNullOrEmpty()
                            )
                                null
                            else changeTitleKey(api.endpoint, key)
                        }
                    } catch (cancelled: CancellationException) {
                        interrupted(uncertain)
                        throw cancelled
                    }
                if (result !is SessionResult.Success) {
                    failure =
                        when {
                            result is SessionResult.Failure && result.replyLost -> uncertain
                            updating -> PARTIAL
                            else ->
                                "Could not change the key. Check the saved connection and try again."
                        }
                    return
                }
                sessions.serverSettings.removedTitleKey = null
            }
            close()
        } finally {
            saving = false
            refresh()
        }
    }
}
