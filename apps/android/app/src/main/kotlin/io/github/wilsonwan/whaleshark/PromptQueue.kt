package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.HostKeyQuestion
import io.github.wilsonwan.whaleshark.connection.PersonPrompts
import io.github.wilsonwan.whaleshark.connection.SignInNotice
import io.github.wilsonwan.whaleshark.connection.SignInQuestion
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

internal sealed interface Prompt {
    class Trust(val question: HostKeyQuestion, val reply: CompletableDeferred<Boolean>) : Prompt

    class Answer(val question: SignInQuestion, val reply: CompletableDeferred<String?>) : Prompt

    class Notice(val notice: SignInNotice) : Prompt
}

internal class PromptQueue : PersonPrompts {
    val pending = MutableStateFlow<List<Prompt>>(emptyList())

    override suspend fun trustHostKey(question: HostKeyQuestion) =
        ask<Boolean> { Prompt.Trust(question, it) }

    override suspend fun answer(question: SignInQuestion) =
        ask<String?> { Prompt.Answer(question, it) }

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

    fun dismiss(prompt: Prompt) {
        pending.update { it - prompt }
    }
}
