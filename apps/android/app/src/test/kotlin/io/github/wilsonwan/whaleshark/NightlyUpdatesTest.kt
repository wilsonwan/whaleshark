package io.github.wilsonwan.whaleshark

import android.content.pm.PackageInfo
import android.content.pm.Signature
import android.content.pm.SigningInfo
import androidx.compose.ui.test.*
import java.io.ByteArrayInputStream
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow

internal const val NIGHTLY = "1.2.3-nightly.20261222.1"
private const val NIGHTLY_FOLDER = "$RELEASES/download/v$NIGHTLY/"
private const val NIGHTLY_APK = NIGHTLY_FOLDER + "whaleshark-android-$NIGHTLY.apk"

/** The signed list of [NIGHTLY], made by the desktop app's code, with the nightly key. */
internal object NightlyExamples {
    private val good = UpdateExamples.cases("nightlySignatures").first()
    val stableSigned =
        UpdateExamples.cases("nightlySignatures").single {
            it.text("name") == "stable read as nightly"
        }
    val key = checkNotNull(ReleaseKey.read(good.text("key"), ReleaseChannel.NIGHTLY))
    val sums = good.text("sums").toByteArray(Charsets.ISO_8859_1)
    val signature = good.text("signature").encodeToByteArray()
    val digest = checkNotNull(readSignedList(sums)?.get(apkName(NIGHTLY)))

    fun web(
        key: ReleaseKey = this.key,
        signature: () -> WebAnswer = { WebAnswer(this.signature) },
        others: (String) -> WebAnswer = { error("Unexpected $it") },
    ) =
        Web(key) { url ->
            when (url) {
                NIGHTLY_FOLDER + "SHA256SUMS" -> redirect(STORED + "nightly-sums")
                STORED + "nightly-sums" -> WebAnswer(sums)
                NIGHTLY_FOLDER + "SHA256SUMS.sig" -> signature()
                else -> others(url)
            }
        }
}

private fun channelOf(kind: String) =
    if (kind == "nightly") ReleaseChannel.NIGHTLY else ReleaseChannel.STABLE

class NightlyVersionTest {
    @Test
    fun itAgreesWithTheReleaseScriptsOnEveryNightlyVersion() {
        val cases = UpdateExamples.cases("nightlyVersions")
        assertTrue(cases.size > 20)
        for (case in cases) {
            val version = case.text("version")
            val nightly = Nightly.parse(version)
            assertEquals(version, case.getValue("nightly").jsonPrimitive.boolean, nightly != null)
            assertEquals(version, case.getValue("code").jsonPrimitive.longOrNull, nightly?.code)
            assertEquals(version, nightly != null, ReleaseChannel.NIGHTLY.publishes(version))
        }
    }

    @Test
    fun itAgreesWithTheReleaseScriptsOnWhichNightlyIsNewer() {
        val cases = UpdateExamples.cases("nightlyOrder")
        assertTrue(cases.size > 50)
        for (case in cases) {
            val (version, running) = case.text("version") to case.text("running")
            assertEquals(
                "$version over $running",
                case.getValue("newer").jsonPrimitive.boolean,
                ReleaseChannel.NIGHTLY.newer(version, running),
            )
        }
    }

    @Test
    fun aBuildFollowsTheChannelOfItsOwnVersion() {
        assertEquals(ReleaseChannel.NIGHTLY, ReleaseChannel.of(NIGHTLY))
        for (version in listOf("1.0.0", "0.0.0", "1.0.0-debug", "$NIGHTLY-debug", "")) assertEquals(
            version,
            ReleaseChannel.STABLE,
            ReleaseChannel.of(version),
        )
    }

    @Test
    fun eachChannelMovesOnlyToANewerVersionOfItsOwn() {
        val stable = ReleaseChannel.STABLE
        val nightly = ReleaseChannel.NIGHTLY
        assertTrue(stable.newer("1.0.1", "1.0.0"))
        assertFalse(stable.newer("1.0.1-nightly.20261222.1", "1.0.0"))
        assertFalse(stable.newer("1.0.0", NIGHTLY))
        assertFalse(stable.publishes(NIGHTLY))
        assertTrue(nightly.newer("1.2.3-nightly.20261222.2", NIGHTLY))
        assertTrue(nightly.newer("1.2.4-nightly.20261201.1", NIGHTLY))
        assertFalse(nightly.newer(NIGHTLY, NIGHTLY))
        assertFalse(nightly.newer("1.2.3-nightly.20261221.9", NIGHTLY))
        assertFalse(nightly.newer("1.2.3", NIGHTLY))
        assertFalse(nightly.newer("9.9.9", NIGHTLY))
        assertFalse(nightly.newer("1.2.3-nightly.20261222.2", "1.0.0"))
        assertFalse(nightly.publishes("1.2.3"))
        assertNull(stable.code("1.0.0"))
        assertEquals(26122201L, nightly.code(NIGHTLY))
    }
}

class NightlySignatureTest {
    @Test
    fun itAgreesWithTheDesktopAppOnEveryNightlySignature() {
        val cases = UpdateExamples.cases("nightlySignatures")
        assertTrue(cases.size >= 8)
        for (case in cases) {
            val sums = case.text("sums").toByteArray(Charsets.ISO_8859_1)
            val channel = channelOf(case.text("kind"))
            val signs =
                ReleaseKey.read(case.text("key"), channel)?.signs(sums, case.text("signature"))
            assertEquals(
                case.text("name"),
                case.getValue("ok").jsonPrimitive.boolean,
                signs == true,
            )
        }
    }

    @Test
    fun eachBuildReadsOnlyTheKeyOfItsOwnChannel() {
        val nightlyKey = UpdateExamples.cases("nightlySignatures").first().text("key")
        val stableKey = UpdateExamples.good.text("key")
        assertNotNull(ReleaseKey.read(nightlyKey, ReleaseChannel.NIGHTLY))
        assertNull(ReleaseKey.read(nightlyKey, ReleaseChannel.STABLE))
        assertNull(ReleaseKey.read(nightlyKey))
        assertNotNull(ReleaseKey.read(stableKey))
        assertNull(ReleaseKey.read(stableKey, ReleaseChannel.NIGHTLY))
    }

    @Test
    fun aNightlyDigestComesOnlyFromAListSignedWithTheNightlyKey() {
        val web = NightlyExamples.web()
        assertEquals(NightlyExamples.digest, runBlocking { web.files.digest(NIGHTLY) })
        val stableKey = NightlyExamples.web(key = UpdateExamples.key)
        assertThrows(Unsigned::class.java) { runBlocking { stableKey.files.digest(NIGHTLY) } }
        val stableSignature = NightlyExamples.stableSigned.text("signature").encodeToByteArray()
        val stableSigned = NightlyExamples.web(signature = { WebAnswer(stableSignature) })
        assertThrows(Unsigned::class.java) { runBlocking { stableSigned.files.digest(NIGHTLY) } }
        val unsigned = NightlyExamples.web(signature = { WebAnswer(404) })
        assertThrows(Unsigned::class.java) { runBlocking { unsigned.files.digest(NIGHTLY) } }
    }

    @Test
    fun aStableBuildRefusesANightlyList() {
        val web =
            signed(
                sums = NightlyExamples.sums,
                signature = { WebAnswer(NightlyExamples.signature) },
            )
        assertThrows(Unsigned::class.java) { runBlocking { web.files.digest("1.2.3") } }
    }
}

class NightlyFeedTest {
    private val connections = mutableListOf<AnswerConnection>()

    private fun feed(answer: (String) -> WebAnswer) =
        NightlyFeed("1.2.3-nightly.20261221.1") { url ->
            AnswerConnection(url, answer(url.toString())).also(connections::add)
        }

    private fun stored(body: String) = stored(body.encodeToByteArray())

    private fun stored(bytes: ByteArray, answer: WebAnswer = WebAnswer(bytes)) = feed { url ->
        if (url == NIGHTLY_FEED) redirect(STORED + "nightly.json?sig=1") else answer
    }

    private fun latest(feed: NightlyFeed) = runBlocking { feed.latest() }

    @Test
    fun itReadsTheNewestNightlyFromThePointerThroughTheStorageHost() {
        assertEquals(NIGHTLY, latest(stored("""{"version":"$NIGHTLY"}""")))
        assertEquals(
            listOf(NIGHTLY_FEED, STORED + "nightly.json?sig=1"),
            connections.map {
                it.url.toString()
            },
        )
        val first = connections.first()
        assertFalse(first.instanceFollowRedirects)
        assertEquals("Whaleshark/1.2.3-nightly.20261221.1", first.getRequestProperty("User-Agent"))
        assertEquals(
            NIGHTLY,
            latest(stored("""{"commit":"abc","version":"$NIGHTLY","notes":[1]}""")),
        )
        assertEquals(NIGHTLY, latest(stored(" {\"version\":\"$NIGHTLY\"}\n")))
    }

    @Test
    fun aMissingOrMalformedPointerMeansNoUpdate() {
        assertNull(latest(feed { WebAnswer(404) }))
        assertNull(latest(stored(ByteArray(0), WebAnswer(404))))
        val malformed =
            listOf(
                "{",
                "null",
                "[]",
                "\"$NIGHTLY\"",
                "{}",
                """{"version":null}""",
                """{"version":1}""",
                """{"version":["$NIGHTLY"]}""",
                """{"Version":"$NIGHTLY"}""",
                """{"version":"v$NIGHTLY"}""",
                """{"version":"1.2.4"}""",
                """{"version":"1.2.3-nightly.20261322.1"}""",
                """{"version":"$NIGHTLY "}""",
            )
        for (text in malformed) assertNull(text, latest(stored(text)))
        assertNull(latest(stored(byteArrayOf(0xc3.toByte(), 0x28))))
        val padded = """{"version":"$NIGHTLY"}""".padEnd(SUMS_LIMIT)
        assertEquals(NIGHTLY, latest(stored(padded)))
        assertNull(latest(stored(padded + " ")))
        val endless = padded.encodeToByteArray() + ByteArray(10)
        assertNull(latest(stored(endless, WebAnswer(body = ByteArrayInputStream(endless)))))
    }

    @Test
    fun anythingElseIsAFailedCheck() {
        val refused =
            listOf<(String) -> WebAnswer>(
                { WebAnswer(500) },
                { WebAnswer(ByteArray(0)) },
                { redirect("https://example.com/nightly.json") },
                { redirect(STORED + "same") },
            )
        for (answer in refused) assertThrows(Unreadable::class.java) { latest(feed(answer)) }
        assertThrows(IOException::class.java) { latest(feed { throw IOException("offline") }) }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class NightlyUpdatesTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    @Test
    fun aNightlyBuildOffersOnlyANewerNightly() = runTest {
        var latest: String? = "1.2.3-nightly.20261222.2"
        val updates = Updates(app, backgroundScope, NIGHTLY, { latest })
        assertTrue(updates.published)
        updates.check()
        assertEquals(UpdateResult.AVAILABLE, updates.state.result)
        assertEquals("1.2.3-nightly.20261222.2", updates.offer)
        for (answer in listOf(null, NIGHTLY, "1.2.3-nightly.20261221.1", "1.2.4", "2.0.0")) {
            latest = answer
            updates.check()
            assertEquals("$answer", UpdateResult.CURRENT, updates.state.result)
            assertNull("$answer", updates.offer)
        }
        latest = "1.2.3-nightly.20261223.1"
        updates.check()
        updates.later()
        assertNull(updates.offer)
        latest = "1.2.3-nightly.20261223.2"
        updates.check()
        assertEquals("1.2.3-nightly.20261223.2", updates.offer)
    }

    @Test
    fun aStableBuildNeverOffersANightly() = runTest {
        val updates = Updates(app, backgroundScope, "1.0.0", { "1.0.1-nightly.20261222.1" })
        updates.check()
        assertEquals(UpdateResult.CURRENT, updates.state.result)
        assertNull(updates.offer)
    }

    @Test
    fun aDebugBuildCarriesNoKeyOfEitherChannel() {
        for (channel in ReleaseChannel.entries) assertNull(releaseKey(app.assets, channel))
    }

    @Test
    fun aNightlyUpdateMustHaveTheVersionCodeOfItsVersion() {
        val mine = setOf(Signature("0a"))
        val running = AppIdentity("app.nightly", NIGHTLY, 26122201, mine)
        val next = "1.2.3-nightly.20261222.2"
        val update = AppIdentity("app.nightly", next, 26122202, mine)
        val expected = ReleaseChannel.NIGHTLY.code(next)
        assertTrue(update.updates(running, next, expected))
        for (other in
            listOf(
                update.copy(code = 26122203),
                update.copy(code = 26122201),
                update.copy(name = "app"),
                update.copy(signers = setOf(Signature("0b"))),
            )) assertFalse("$other", other.updates(running, next, expected))
        val stable = AppIdentity("app", "1.0.0", 1_000_000, mine)
        val nightlyApk = AppIdentity("app.nightly", next, 26122202, mine)
        assertFalse(nightlyApk.updates(stable, next))
        assertFalse(nightlyApk.updates(stable, "1.0.1"))
    }

    @Test
    fun theInstallerRefusesANightlyWithAnotherVersionCode() {
        val phone = PhoneInstaller(app, ReleaseChannel.NIGHTLY)
        val file = phone.file()
        file.writeBytes(ByteArray(1000) { it.toByte() })
        val digest = MessageDigest.getInstance("SHA-256").digest(file.readBytes()).toHexString()
        val packages = shadowOf(app.packageManager)
        fun info(version: String, code: Long) =
            PackageInfo().apply {
                packageName = app.packageName
                versionName = version
                longVersionCode = code
                signingInfo =
                    Shadow.newInstanceOf(SigningInfo::class.java).also {
                        shadowOf(it).setSignatures(arrayOf(Signature("0a")))
                    }
            }
        packages.installPackage(info(NIGHTLY, 26122201))
        val next = "1.2.3-nightly.20261222.3"
        packages.setPackageArchiveInfo(file.path, info(next, 26122202))
        val failure =
            assertThrows(UpdateFailure::class.java) { phone.prepare(file, next, digest) {} }
        assertEquals(UpdateProblem.WRONG_APP, failure.problem)
        packages.setPackageArchiveInfo(file.path, info(next, 26122203))
        phone.abandon(phone.prepare(file, next, digest) {})
    }

    @Test
    fun theNotesOfANightlyAreReadByItsTag() {
        val asked = mutableListOf<String>()
        val notes =
            ReleaseNotes(NIGHTLY) { url ->
                asked += url.toString()
                AnswerConnection(url, releaseReply(tag = "v$NIGHTLY"))
            }
        assertEquals(NotesReply.Found("The notes"), runBlocking { notes.read() })
        assertEquals(listOf(RELEASE_BY_TAG + NIGHTLY), asked)
        val empty =
            ReleaseNotes(NIGHTLY) { url ->
                AnswerConnection(
                    url,
                    releaseReply(kotlinx.serialization.json.JsonNull, "v$NIGHTLY"),
                )
            }
        assertEquals(NotesReply.Found(""), runBlocking { empty.read() })
        assertEquals(
            NotesReply.Failed(NotesFailure.DEVELOPMENT),
            runBlocking { ReleaseNotes("$NIGHTLY-debug") { error("asked") }.read() },
        )
    }
}

class ReleaseArchivesTest {
    private val archive = "$RELEASES/download/v$NIGHTLY/whaleshark-server-$NIGHTLY-linux-x64.tar.gz"

    private fun gone(
        url: String = archive,
        answer: () -> WebAnswer,
    ): Pair<Boolean, AnswerConnection?> {
        var connection: AnswerConnection? = null
        val archives =
            ReleaseArchives(NIGHTLY) { url ->
                AnswerConnection(url, answer()).also { connection = it }
            }
        return runBlocking { archives.gone(url) } to connection
    }

    @Test
    fun onlyGitHubSayingTheArchiveIsMissingCountsAsGone() {
        val (missing, connection) = gone { WebAnswer(404) }
        assertTrue(missing)
        checkNotNull(connection)
        assertEquals(archive, connection.url.toString())
        assertEquals("HEAD", connection.requestMethod)
        assertFalse(connection.instanceFollowRedirects)
        assertTrue(connection.closed.count == 0L)
        assertFalse(gone { redirect(STORED + "a") }.first)
        assertFalse(gone { WebAnswer(500) }.first)
        assertFalse(gone { throw IOException("offline") }.first)
        assertEquals(false to null, gone("https://example.com/a.tar.gz") { WebAnswer(404) })
    }
}

/** A nightly build, with the nightly key and a list signed by it. */
class NightlyApp : UpdatingApp() {
    override val running = "1.2.3-nightly.20261221.1"

    override val web = NightlyExamples.web { if (it == NIGHTLY_APK) apk() else error(it) }
}

@Config(application = NightlyApp::class)
class NightlyInstallTest : ShellFixture() {
    private val nightly
        get() = compose.activity.application as NightlyApp

    @Test
    fun theAboutPageOffersTheNewerNightlyAndInstallsItsSignedDownload() {
        openSettings("about")
        val updates = nightly.updates
        compose.waitUntil(5000) { updates.install != null && !updates.state.checking }
        nightly.latestRelease = { NIGHTLY }
        compose.runOnUiThread { updates.checkNow() }
        awaitTag("about-update-download")
        tag("update-offer").assertTextEquals("Version $NIGHTLY is available.")
        tap("about-update-download")
        compose.waitUntil(5000) { nightly.installs.committed.size == 1 }
        assertEquals(NightlyExamples.digest, nightly.installs.digest)
        compose.runOnUiThread { updates.install?.cancel() }
        assertEquals(InstallState.Installing, updates.install?.state)
    }
}
