package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.HostKeyQuestion
import io.github.wilsonwan.whaleshark.connection.LetInQuestion
import io.github.wilsonwan.whaleshark.connection.PersonPrompts
import io.github.wilsonwan.whaleshark.connection.SignInNotice
import io.github.wilsonwan.whaleshark.connection.SignInQuestion
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

internal sealed interface Prompt {
    class Changed(val computer: ListedComputer) : Prompt

    class Trust(val question: HostKeyQuestion, val reply: CompletableDeferred<Boolean>) : Prompt

    class Answer(val question: SignInQuestion, val reply: CompletableDeferred<String?>) : Prompt

    class LetIn(val question: LetInQuestion, val reply: CompletableDeferred<Boolean>) : Prompt

    class Notice(val notice: SignInNotice) : Prompt
}

internal class PromptQueue : PersonPrompts {
    val pending = MutableStateFlow<List<Prompt>>(emptyList())

    override suspend fun trustHostKey(question: HostKeyQuestion) =
        ask<Boolean> { Prompt.Trust(question, it) }

    override suspend fun answer(question: SignInQuestion) =
        ask<String?> { Prompt.Answer(question, it) }

    override suspend fun letIn(question: LetInQuestion) =
        ask<Boolean> { Prompt.LetIn(question, it) }

    private suspend fun <T> ask(create: (CompletableDeferred<T>) -> Prompt): T {
        val reply = CompletableDeferred<T>()
        val prompt = create(reply)
        pending.update { it + prompt }
        try {
            return reply.await()
        } finally {
            dismiss(prompt)
        }
    }

    override fun notice(notice: SignInNotice) {
        pending.update { it + Prompt.Notice(notice) }
    }

    fun changed(computer: ListedComputer) {
        pending.update { it + Prompt.Changed(computer) }
    }

    fun dismiss(prompt: Prompt) {
        pending.update { it - prompt }
    }
}
