package io.github.wilsonwan.whaleshark.setup

import kotlin.math.sign
import org.junit.Assert.*
import org.junit.Test

internal const val FACTS =
    """os=Linux
arch=x86_64
libc=glibc 2.28
systemd=yes
linger=yes
fetch=curl
packages=apt
tools=sha256sum tar gzip
free=716800
current=1.2.3
service=yes
"""

class ProbeTest {
    private fun parse(text: String) = parseProbe(text, "box", boundaryRelease)

    @Test
    fun versionsAgreeWithProtocol() {
        for (line in resource("versions.txt").decodeToString().lines()) {
            val (a, b, expected) = line.split(" ")
            val left = ServerVersion.parse(a)
            val right = ServerVersion.parse(b)
            val actual =
                if (left == null || right == null) "invalid"
                else left.compareTo(right).sign.toString()
            assertEquals(line, expected, actual)
        }
        val longest = "1.0.0+" + "a".repeat(58)
        assertNotNull(ServerVersion.parse(longest))
        assertNull(ServerVersion.parse(longest + "a"))
        assertNull(ServerVersion.parse("1.0.0\n"))
    }

    @Test
    fun onlyAnExplicitNoneMeansNotInstalled() {
        assertNull(parse(FACTS.trim()))
        for (line in FACTS.trimEnd().lines()) {
            assertNull(parse(FACTS.replace("$line\n", "")))
            assertNull(parse(FACTS + "$line\n"))
            if (!line.startsWith("tools="))
                assertNull(parse(FACTS.replace(line, line.substringBefore("=") + "=")))
        }
        for (bad in
            listOf(
                "free=9007199254740992",
                "free=+1",
                "free=1.0",
                "free=-1",
                "free=1e2",
                "free=1 ",
                "current=bad",
                "current= none",
                "current=1.0.0+" + "a".repeat(59),
                "tools=tar gzip tar tar",
                "tools=cat",
                "fetch=other",
                "packages=other",
                "linger=1",
                "systemd=true",
                "service=1",
                "os=foo\u0000",
                "arch=x\u0080",
                "libc=\ufffd",
                "os=" + "é".repeat(128) + "a",
            )) {
            val key = bad.substringBefore("=")
            assertNull(bad, parse(FACTS.replace(Regex("(?m)^$key=.*"), bad)))
        }
        for (extra in
            listOf(
                "=a",
                "a",
                "x=y",
                "versions=none",
                "versions=0.0.0+" + "b".repeat(59),
                "",
            )) assertNull(parse(FACTS + extra + "\n"))
        val info =
            checkNotNull(
                parse(
                    FACTS.replace("Linux", "é".repeat(128))
                        .replace("716800", "9007199254740991")
                        .replace("1.2.3", "none")
                )
            )
        assertEquals(9007199254740991L, info.free)
        assertNull(info.current)
        assertNull(info.previous)
    }

    @Test
    fun reportsKeptVersionsAndTheMostRecentEarlierVersion() {
        val text =
            FACTS +
                listOf(
                        "1.0.0",
                        "1.2.3+build",
                        "2.0.0",
                        "1.2.3-rc.2",
                        "1.2.3-rc.10",
                        "0.0.1",
                        "0.1.1",
                        "1.2.2",
                    )
                    .joinToString("") { "versions=$it\n" }
        assertEquals(8, parse(text)?.versions?.size)
        assertEquals("1.2.3-rc.10", parse(text)?.previous?.text)
        assertNull(parse(text + "versions=3.0.0\n"))
    }

    @Test
    fun reportsPlatformInDesktopOrder() {
        for (arch in listOf("x86_64", "aarch64", "arm64")) {
            val info =
                checkNotNull(
                    parse(
                        FACTS.replace("x86_64", arch)
                            .replace("curl", "none")
                            .replace("sha256sum tar gzip", "")
                            .replace("linger=yes", "linger=unknown")
                    )
                )
            assertNull(info.unsupported)
            assertEquals(if (arch == "x86_64") 1 else 160 * 1024 * 1024, info.size)
            assertEquals(
                "box needs curl or wget, sha256sum, tar, gzip. Run this in a terminal on it, " +
                    "then check again: sudo apt install curl ca-certificates coreutils tar gzip",
                info.missing,
            )
        }
        for ((manager, advice) in
            mapOf(
                "apt" to
                    "Run this in a terminal on it, then check again: sudo apt install curl ca-certificates",
                "dnf" to
                    "Run this in a terminal on it, then check again: sudo dnf install curl ca-certificates",
                "zypper" to
                    "Run this in a terminal on it, then check again: sudo zypper install curl ca-certificates",
                "pacman" to
                    "Run this in a terminal on it, then check again: sudo pacman -S curl ca-certificates",
                "none" to "Install that on it, then check again.",
            )) {
            val text = FACTS.replace("fetch=curl", "fetch=none").replace("=apt", "=$manager")
            assertEquals("box needs curl or wget. $advice", parse(text)!!.missing)
        }
        for (lib in listOf("glibc 2.28.3", "glibc 3.0", "glibc 2.29")) assertNull(
            checkNotNull(parse(FACTS.replace("glibc 2.28", lib))).unsupported
        )
        for (lib in
            listOf("glibc 2.27", "glibc 1.99", "unknown", "musl", "glibc 2.30a")) assertTrue(
            parse(FACTS.replace("glibc 2.28", lib))!!.unsupported!!.contains("2.28")
        )
        val missing = FACTS.replace("systemd=yes", "systemd=no")
        assertTrue(parse(missing)!!.unsupported!!.contains("manager"))
        val cpu = missing.replace("x86_64", "sparc")
        assertTrue(parse(cpu)!!.unsupported!!.contains("x64"))
        assertTrue(parse(cpu.replace("Linux", "Darwin"))!!.unsupported!!.contains("Linux"))
    }
}
