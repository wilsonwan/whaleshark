package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.PageProblem
import io.github.wilsonwan.whaleshark.protocol.PORT_FAMILY
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SessionPort
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** How often the ports are looked up while the page with them is on the screen. */
internal val portsLookEvery = 3.seconds
internal const val ENCRYPTED_PAGE = "Pages with https do not open here. Try http."
private const val JPEG_QUALITY = 85

private fun Bitmap.encoded(): Pair<ByteArray, String> {
    fun encode(format: Bitmap.CompressFormat, quality: Int) =
        ByteArrayOutputStream().also { compress(format, quality, it) }.toByteArray()
    val png = encode(Bitmap.CompressFormat.PNG, 100)
    return if (png.size <= 5 * 1024 * 1024) png to "png"
    else encode(Bitmap.CompressFormat.JPEG, JPEG_QUALITY) to "jpg"
}

/** The browser of a session. Its page stays open while the person looks at something else. */
internal class SessionBrowser(private val machine: MachineSessions, private val session: String) {
    val servers = SessionServers(machine, session)

    private val computer
        get() = machine.name.marked()

    /** The ports of the session's programs, or null until they were looked up. */
    var ports by mutableStateOf<List<SessionPort>?>(null)
        private set

    /** Why there are no ports to choose from. */
    var portsFailure by mutableStateOf<String?>(null)
        private set

    /** What is wrong with what the person asked for last. */
    var notice by mutableStateOf<String?>(null)
        private set

    /** What this phone lacks to show pages at all, or null. */
    val needs
        get() = machine.browsers.needs

    private class Page(val here: WebAddress.Here, val view: PageView) {
        val current: WebAddress.Here
            get() {
                val now = webAddress(view.facts.address) as? WebAddress.Here
                return if (now?.origin == here.origin) now else here
            }
    }

    private var page by mutableStateOf<Page?>(null)

    var opening by mutableStateOf<WebAddress.Here?>(null)
        private set

    val view
        get() = page?.view

    var wide by mutableStateOf(false)
        private set

    /** Another address that the page wants to open. */
    var leaving by mutableStateOf<WebAddress?>(null)

    var drawing by mutableStateOf(false)
        private set

    var marking by mutableStateOf<PageMarks?>(null)
        private set

    val notes = mutableStateListOf<PageMarks>()

    fun resume(note: PageMarks) {
        notice = null
        marking = note
    }

    fun leaveMarks() {
        if (drawing) return
        val note = marking ?: return
        if (note.marks.isEmpty() && note.words.isBlank() && !note.canUndo) notes.remove(note)
        marking = null
    }

    fun mark() {
        val page = page ?: return
        val address = page.current.url.substringBefore('?').substringBefore('#')
        val picture =
            try {
                page.view.picture()
            } catch (_: RuntimeException) {
                null
            }
        if (picture == null) {
            notice = "Could not capture the page. Try again."
            return
        }
        val note = PageMarks(picture, page.view.facts.title, address)
        notes.add(note)
        resume(note)
    }

    fun cancelMarks() {
        if (drawing) return
        marking?.let { notes.remove(it) }
        marking = null
        notice = null
    }

    fun addMarks(colors: MarkColors, placed: () -> Unit) {
        val marks = marking ?: return
        if (drawing || marks.words.isBlank() || marks.marks.isEmpty()) return
        drawing = true
        notice = null
        val note = marks.note()
        machine.scope.launch {
            try {
                val (bytes, type) = withContext(machine.worker) { marks.picture(colors).encoded() }
                check(bytes.isNotEmpty())
                val input = machine.composer?.takeIf { machine.selected.value == session }?.input
                val target = input?.attachmentTarget()
                if (target == null) {
                    notice = "The message box takes no picture now. Try again in a moment."
                    return@launch
                }
                val names = input.draft.chips.map { it.name }.toSet()
                val number = generateSequence(1) { it + 1 }.first { "note-$it.$type" !in names }
                val file =
                    PickedFile(
                        "note-$number.$type",
                        bytes.size.toLong(),
                        image = true,
                        pageNote = note,
                        pagePicture = bytes,
                    ) {
                        ByteArrayInputStream(bytes)
                    }
                if (input.attach(target, listOf(file), emptyList())) {
                    marking = null
                    notes.remove(marks)
                    placed()
                } else notice = input.attachmentErrors.firstOrNull() ?: "Could not add the picture."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                notice = "Could not make the picture. Your note is still here. Try again."
            } finally {
                drawing = false
            }
        }
    }

    val address: String?
        get() = (page?.current ?: opening)?.shown

    fun tooOld(connection: Connected?) = connection != null && PORT_STREAMS !in connection.features

    fun listsPorts(connection: Connected?) =
        connection != null && SESSION_PORTS in connection.features

    /** Whether the settings of the computer let its ports through. */
    var allowed by mutableStateOf(allows())
        private set

    private fun allows() = machine.serverSettings.current?.allowPortForwardStreams != false

    /** Runs while the browser is on the screen. */
    suspend fun follow(connection: Connected?): Unit = coroutineScope {
        if (needs != null) return@coroutineScope
        ports = null
        portsFailure = null
        launch { machine.link.directory.snapshot.collect { allowed = allows() } }
        if (connection == null) return@coroutineScope
        launch {
            snapshotFlow { view?.facts?.problem }
                .collect { problem ->
                    if (problem == PageProblem.AWAY && machine.connection === connection) reload()
                }
        }
        if (SESSION_SERVERS in connection.features) {
            snapshotFlow { page == null && opening == null }
                .collectLatest { choosing -> if (choosing) servers.follow(connection) }
            return@coroutineScope
        }
        if (!listsPorts(connection)) return@coroutineScope
        snapshotFlow { page == null && opening == null && allowed }
            .collectLatest { choosing ->
                while (choosing) {
                    look(connection)
                    delay(portsLookEvery)
                }
            }
    }

    private suspend fun look(connection: Connected) {
        when (val found = servers.lookup(connection) ?: return) {
            is SessionResult.Success -> {
                ports = found.value
                portsFailure = null
            }
            is SessionResult.Failure -> portsFailure = found.message.marked()
        }
    }

    fun go(text: String) {
        notice = null
        when (val asked = webAddress(text)) {
            is WebAddress.Here -> open(asked)
            WebAddress.Encrypted -> notice = ENCRYPTED_PAGE
            is WebAddress.Web -> notice = "Only pages of programs on $computer open here."
            WebAddress.Unreadable -> notice = "Type a port, or an address such as localhost:3000."
        }
    }

    fun addressNotice(connection: Connected?, here: WebAddress.Here? = page?.here) =
        if (here?.family != null && connection != null && PORT_FAMILY !in connection.features)
            "Update the server to open explicit IP addresses."
        else null

    var terminalAddress by mutableStateOf<String?>(null)
        private set

    fun open(here: WebAddress.Here, requested: String? = null) {
        terminalAddress = requested
        notice = addressNotice(machine.connection, here)
        leaving = null
        if (notice != null) return
        val page = page
        if (page?.here?.origin == here.origin && !page.view.facts.ended) {
            page.view.load(here.url)
            return
        }
        this.page = null
        opening = here
        machine.scope.launch { begin(here) }
    }

    private suspend fun begin(here: WebAddress.Here) {
        val browsers = machine.browsers
        val made =
            try {
                browsers.open(
                    here.origin,
                    { machine.link.openPort(online(), session, here.origin.port, here.family) },
                    { url -> leave(here, url) },
                    { page = null },
                )
            } catch (failure: Exception) {
                if (opening === here) {
                    opening = null
                    if (failure !is CancellationException)
                        notice = "Could not open the page. Try again."
                }
                if (failure is CancellationException) throw failure
                return
            }
        if (opening !== here) {
            browsers.close(made)
            return
        }
        opening = null
        page = Page(here, made)
        if (wide) made.wide(true)
        made.load(here.url)
    }

    private fun online() = machine.connection ?: throw NotConnectedException()

    private fun leave(from: WebAddress.Here, url: String) {
        if (page?.here !== from) return
        leaving = webAddress(url).takeUnless { it == WebAddress.Unreadable }
    }

    fun reload() {
        val page = page ?: return
        if (addressNotice(machine.connection) != null) return
        leaving = null
        if (page.view.facts.ended) open(page.current) else page.view.reload()
    }

    fun widen() {
        wide = !wide
        view?.wide(wide)
    }

    /** Lets the computer pass on its ports, and then loads the page. */
    fun allow() {
        val writer = machine.serverSettings
        writer.save(SettingsChange(allowPortForwardStreams = true)) { reload() }
    }

    fun close() {
        terminalAddress = null
        opening = null
        leaving = null
        notice = null
        ports = null
        val view = view ?: return
        page = null
        machine.browsers.close(view)
    }

    /** Puts a picture of the page into the message box and calls [placed]. */
    fun picture(placed: () -> Unit) {
        val shot = view?.picture() ?: return
        val name =
            address.orEmpty().substringBefore('?').substringBefore('#').map {
                if (it.isLetterOrDigit()) it else '-'
            }
        drawing = true
        notice = null
        machine.scope.launch {
            val (bytes, type) = withContext(machine.worker) { shot.encoded() }
            drawing = false
            val input = machine.composer?.takeIf { machine.selected.value == session }?.input
            val target = input?.attachmentTarget()
            if (target == null) {
                notice = "The message box takes no picture now. Try again in a moment."
                return@launch
            }
            val file =
                PickedFile(
                    name.joinToString("").trim('-').take(LONGEST_NAME) + ".$type",
                    bytes.size.toLong(),
                    image = true,
                ) {
                    ByteArrayInputStream(bytes)
                }
            if (input.attach(target, listOf(file), emptyList())) placed()
            else notice = input.attachmentErrors.firstOrNull() ?: "Could not add the picture."
        }
    }
}

private const val LONGEST_NAME = 60
