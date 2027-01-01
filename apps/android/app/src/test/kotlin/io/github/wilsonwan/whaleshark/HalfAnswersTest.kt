package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.PiDialog
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import org.junit.Assert.*
import org.junit.Test

class HalfAnswersTest {
    private fun key(session: String, at: Long = 1) =
        AnswerKey("m", session, "e", SessionRequest("r", "question", at, 1))

    private fun asked(text: String) =
        RequestDetails.Questions(
            listOf(
                Question(text, null, emptyList(), false, true),
                Question("And then?", null, emptyList(), true, true),
            )
        )

    private val half = listOf(Response(setOf("Unit")), Response().write("not \"yet\"", true))

    private fun List<Response>.words() = map { it.selected to it.written.text }

    @Test
    fun undoingAnEditLeavesNoPiPrefillToReturnToTheMessageBox() {
        val question =
            Question(
                "Notes\nFirst draft",
                null,
                emptyList(),
                false,
                true,
                piDialog = PiDialog("editor", 5, null),
            )
        val asked = RequestDetails.Questions(listOf(question))
        val answers = HalfAnswers()
        val key = key("s")
        val initial = answers.of(key, asked)
        answers.keep(key, asked, listOf(Response().write("My draft", false)))
        assertEquals(listOf("My draft"), answers.written(key))
        answers.keep(key, asked, initial)
        assertTrue(answers.written(key).isEmpty())
        assertEquals(0, answers.writtenCount("m"))
        assertEquals("First draft", answers.of(key, asked).single().written.text)
    }

    @Test
    fun emptyAndEditedPiDraftsBothSurviveReopening() {
        val editor =
            Question(
                "Notes\nOne\nTwo",
                null,
                emptyList(),
                false,
                true,
                piDialog = PiDialog("editor", 5, null),
            )
        val questions = RequestDetails.Questions(listOf(editor))
        val before = HalfAnswers()
        assertEquals("One\nTwo", before.of(key("s"), questions).single().written.text)
        before.keep(key("s"), questions, listOf(Response()))
        before.keep(key("t"), questions, listOf(Response().write("My\nedit", false)))
        val after = HalfAnswers()
        after.restore(before.save())
        assertEquals("", after.of(key("s"), questions).single().written.text)
        assertEquals("My\nedit", after.of(key("t"), questions).single().written.text)
    }

    @Test
    fun answersComeBackAfterTheAppWasClosed() {
        val before = HalfAnswers()
        before.keep(key("s"), asked("Which?"), half)
        val after = HalfAnswers()
        after.restore(before.save())
        assertEquals(half.words(), after.of(key("s"), asked("Which?")).words())
    }

    @Test
    fun answersBelongToOneRequestWithTheSameQuestions() {
        val answers = HalfAnswers()
        answers.keep(key("s"), asked("Which?"), half)
        val none = List(2) { Response() }
        assertEquals(none.words(), answers.of(key("s"), asked("Which one?")).words())
        assertEquals(none.words(), answers.of(key("s", at = 2), asked("Which?")).words())
        assertEquals(none.words(), answers.of(key("other"), asked("Which?")).words())
        answers.forget(key("s"))
        assertEquals(none.words(), answers.of(key("s"), asked("Which?")).words())
    }

    @Test
    fun newerAnswersWinOverTheSavedOnes() {
        val answers = HalfAnswers()
        answers.keep(key("s"), asked("Which?"), half)
        val saved = answers.save()
        val newer = listOf(Response(setOf("Other")), Response())
        answers.keep(key("s"), asked("Which?"), newer)
        answers.restore(saved)
        assertEquals(newer.words(), answers.of(key("s"), asked("Which?")).words())
    }

    @Test
    fun onlyTheNewestAnswersThatFitAreSaved() {
        val answers = HalfAnswers()
        val long = listOf(Response().write("x".repeat(9000), false), Response())
        for (i in 1..16) answers.keep(key("s$i"), asked("Which?"), long)
        val saved = answers.save()
        assertTrue(saved.length <= 101_000)
        val after = HalfAnswers()
        after.restore(saved)
        assertEquals(long.words(), after.of(key("s16"), asked("Which?")).words())
        assertEquals("", after.of(key("s1"), asked("Which?")).first().written.text)
    }
}
