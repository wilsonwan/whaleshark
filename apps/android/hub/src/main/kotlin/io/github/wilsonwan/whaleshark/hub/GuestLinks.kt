package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.GuestAudience
import io.github.wilsonwan.whaleshark.protocol.GuestChoice
import io.github.wilsonwan.whaleshark.protocol.GuestLink
import io.github.wilsonwan.whaleshark.protocol.GuestLoan
import io.github.wilsonwan.whaleshark.protocol.GuestSource
import io.github.wilsonwan.whaleshark.protocol.GuestState
import io.github.wilsonwan.whaleshark.protocol.Guests
import io.github.wilsonwan.whaleshark.protocol.MadeGuestLink
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Collections
import java.util.WeakHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

private typealias GuestsTold = ToldByServer<GuestState>

private val guestPart =
    ServerPart(Guests.FEATURE, Guests.CHANGED, Guests::subscribe, Guests::changed)

/** A session, by the connection of this phone that it is on. */
data class SessionAt(val connection: String, val session: String)

/** A connected computer whose server knows guest links. */
data class GuestComputer(
    val connection: String,
    /** Null until its server told of it. */
    val state: GuestState?,
    /** Whether it lends its sessions to a hub, and takes lent ones as the hub. */
    val lends: Boolean,
)

/**
 * Someone who can look in, as the hub tells it. It has a [loan] in place of a [link] while the hub
 * is not connected to this phone.
 */
data class Guest(
    val id: String,
    val choice: GuestChoice,
    /** Null for a session of a computer that this phone has no connection to. */
    val at: SessionAt?,
    val computer: String,
    val until: Long,
    val openedAt: Long?,
    val watching: Boolean,
    val problem: String?,
    val link: GuestLink? = null,
    val loan: GuestLoan? = null,
) {
    val name
        get() = choice.name

    /** Whether a notice with this id of a link or a loan is about this guest. */
    fun isOf(id: String) = id == link?.id || id == link?.from?.loan || id == loan?.id
}

/** What the open connections tell of guests, by the ids of the computers. */
data class GuestPicture(
    /** The computer whose guest links this phone uses. */
    val hub: String? = null,
    val computers: Map<String, GuestComputer> = emptyMap(),
    /** The connected computers whose server knows no guest links. */
    val old: Set<String> = emptySet(),
    val guests: List<Guest> = emptyList(),
) {
    /** The sessions that somebody watches now. */
    val watched = guests.mapNotNullTo(HashSet()) { guest -> guest.at.takeIf { guest.watching } }

    /** What the hub tells, or null while this phone is not connected to it. */
    val atHub
        get() = computers[hub]?.state
}

/** [address] is shown once: nobody can give it again. */
class MadeLink(
    val name: String,
    val address: String,
    private val id: String,
    private val hub: String,
    private val before: GuestState?,
) {
    private val mutableEnded = MutableStateFlow(false)
    val ended = mutableEnded.asStateFlow()

    internal fun update(computers: Map<String, GuestComputer>) {
        val state = computers[hub]?.state ?: return
        if (state !== before && (!state.on || state.links.none { it.id == id }))
            mutableEnded.value = true
    }
}

/**
 * Follows the guest links of every computer that this phone is connected to, and changes them. Use
 * it on one thread, which [scope] runs on too. [app] is the id of this app.
 */
class GuestLinks(
    private val scope: CoroutineScope,
    private val choice: HubChoice,
    private val app: () -> String,
) {
    private val results = Collections.newSetFromMap(WeakHashMap<MadeLink, Boolean>())
    private val open = linkedMapOf<String, GuestsTold>()
    private val mutablePicture = MutableStateFlow(GuestPicture())
    val picture: StateFlow<GuestPicture> = mutablePicture.asStateFlow()

    private val hub
        get() = choice.state.value.used

    init {
        scope.launch { choice.state.drop(1).collect { look() } }
    }

    fun update(own: List<OwnComputer>) {
        open.follow(own) { GuestsTold(scope, it, guestPart, ::look) }
        look()
    }

    private fun talking() =
        open.values
            .filter { it.connected != null && it.own.computer != null }
            .associateBy { checkNotNull(it.own.computer) }

    private fun look() {
        val talking = talking()
        val computers =
            talking
                .filterValues { !it.old }
                .mapValues { (_, one) ->
                    GuestComputer(one.own.connection, one.state, one.has(Guests.LOANS))
                }
        results.forEach { it.update(computers) }
        mutablePicture.value =
            GuestPicture(hub, computers, talking.keys - computers.keys, guests(computers))
    }

    private fun guests(computers: Map<String, GuestComputer>): List<Guest> {
        fun at(computer: String, choice: GuestChoice) =
            computers[computer]?.let { SessionAt(it.connection, choice.session) }
        val linked =
            computers[hub]?.state?.links.orEmpty().map {
                val computer = it.from?.computer ?: checkNotNull(hub)
                val at = at(computer, it.choice)
                val watched = it.watching > 0
                Guest(
                    it.id,
                    it.choice,
                    at,
                    computer,
                    it.until,
                    it.openedAt,
                    watched,
                    it.problem,
                    link = it,
                )
            }
        val known = linked.mapNotNullTo(HashSet()) { it.link?.from?.loan }
        val lent = computers.flatMap { (computer, one) ->
            one.state
                ?.loans
                .orEmpty()
                .filter { it.used && it.id !in known }
                .map {
                    val at = at(computer, it.choice)
                    val watched = it.watching > 0
                    Guest(
                        it.id,
                        it.choice,
                        at,
                        computer,
                        it.until,
                        null,
                        watched,
                        it.problem,
                        loan = it,
                    )
                }
        }
        return linked + lent
    }

    private suspend fun <T> ask(computer: String?, call: SessionCall<T>): SessionResult<T> =
        talking()[computer]?.answer(call) ?: SessionResult.Failure(AWAY)

    /**
     * Has the hub make a link with a loan of the session, or with none for a session of the hub
     * itself. A loan that no link came to use ends at once.
     */
    private suspend fun makeWith(
        computer: String,
        choice: GuestChoice,
        renews: String?,
        make: (GuestSource?) -> SessionCall<MadeGuestLink>,
    ): SessionResult<MadeLink> {
        val from =
            if (computer == hub) null
            else
                when (val lent = ask(computer, Guests.lend(choice, renews))) {
                    is SessionResult.Failure -> return lent
                    is SessionResult.Success -> GuestSource(computer, lent.value)
                }
        val host = hub
        val before = picture.value.computers[host]?.state
        return when (val made = ask(host, make(from))) {
            is SessionResult.Success ->
                SessionResult.Success(
                    MadeLink(
                            choice.name,
                            made.value.address,
                            made.value.link.id,
                            checkNotNull(host),
                            before,
                        )
                        .also {
                            results.add(it)
                            it.update(picture.value.computers)
                        }
                )
            is SessionResult.Failure -> {
                if (from != null) scope.launch { ask(computer, Guests.takeBack(from.loan)) }
                made
            }
        }
    }

    suspend fun make(computer: String, choice: GuestChoice) =
        makeWith(computer, choice, renews = null) { Guests.make(choice, it) }

    /** Makes a new link for the same guest, whose old one ends. */
    suspend fun renew(guest: Guest): SessionResult<MadeLink> {
        val link = guest.link ?: return SessionResult.Failure(AWAY)
        val computer = link.from?.computer ?: hub ?: return SessionResult.Failure(AWAY)
        return makeWith(computer, link.choice, link.from?.loan) { Guests.renew(link.id, it?.loan) }
    }

    suspend fun takeBack(guest: Guest): SessionResult<Unit> =
        if (guest.link != null) ask(hub, Guests.stop(guest.link.id))
        else ask(guest.computer, Guests.takeBack(guest.id))

    suspend fun switchOn(on: Boolean) = ask(hub, Guests.switch(on, app()))

    /** Chooses whom the links are for, with the public [name] where the person agreed to it. */
    suspend fun letIn(to: GuestAudience, name: String? = null) =
        ask(hub, Guests.outside(to, app(), name))

    suspend fun signOut() = ask(hub, Guests.outside(GuestAudience.HERE, app(), forget = true))

    suspend fun lookAgain() = ask(hub, Guests.lookAgain())
}
