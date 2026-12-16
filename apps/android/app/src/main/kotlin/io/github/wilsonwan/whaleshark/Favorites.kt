package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.FavoriteModel
import io.github.wilsonwan.whaleshark.protocol.validFavorite
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

/** The starred models of one connection, in the order they were starred. */
internal interface Stars {
    val models: List<FavoriteModel>
    val failure: String?

    fun starred(agent: String, model: String) = models.any {
        it.agent == agent && it.model == model
    }

    /** Stars the model, or takes its star away. */
    fun toggle(favorite: FavoriteModel)
}

/** The stars a server keeps, which every client of it shares. */
internal class ServerStars(private val machine: MachineSessions) {
    private val adding = mutableStateMapOf<Pair<String, String>, FavoriteModel>()
    private val removing = mutableStateMapOf<Pair<String, String>, Unit>()
    private var failure by mutableStateOf<String?>(null)

    /** Null on a connection whose server keeps no stars. */
    fun on(connection: Connected?): Stars? {
        if (connection == null || FEATURE !in connection.features) return null
        val listed =
            (machine.link.directory.snapshot.value.entities[KEY]?.data as? EntityData.Favorites)
                ?.models
                .orEmpty()
        val shown =
            listed.filter { it.key !in removing } +
                adding.values.filter { added -> listed.none { it.key == added.key } }
        return object : Stars {
            override val models = shown
            override val failure
                get() = this@ServerStars.failure

            override fun toggle(favorite: FavoriteModel) =
                change(connection, favorite, !starred(favorite.agent, favorite.model))
        }
    }

    private fun change(connection: Connected, favorite: FavoriteModel, star: Boolean) {
        val key = favorite.key
        if (key in adding || key in removing || star && !validFavorite(favorite)) return
        failure = null
        if (star) adding[key] = favorite else removing[key] = Unit
        machine.scope.launch {
            val result =
                machine.actions.write(connection) {
                    if (star) addFavorite(favorite)
                    else removeFavorite(favorite.agent, favorite.model)
                }
            adding.remove(key)
            removing.remove(key)
            if (result is SessionResult.Failure)
                failure =
                    if (result.code == ErrorCodes.LIMIT_REACHED)
                        "The star list is full. Take a star away to add this model."
                    else result.displayMessage()
        }
    }

    private companion object {
        const val FEATURE = "favorites"
        val KEY = EntityKey("favorites", "machine")
    }
}

private val FavoriteModel.key
    get() = agent to model
