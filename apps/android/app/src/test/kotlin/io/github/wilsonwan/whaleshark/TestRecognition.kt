package io.github.wilsonwan.whaleshark

internal class TestRecognition(var installed: Boolean = true) : PhoneRecognition {
    var readiness = "Ready to dictate in English."
    val attempts = mutableListOf<Listening>()
    val last
        get() = attempts.last()

    override fun available() = installed

    override suspend fun status() = readiness

    override fun open() = Listening().also { attempts.add(it) }

    class Listening : PhoneListener {
        lateinit var words: PhoneWords
        var stops = 0
        var releases = 0

        override fun start(words: PhoneWords) {
            this.words = words
        }

        override fun stop() {
            stops++
        }

        override fun close() {
            releases++
        }
    }
}
