package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.protocol.McpSignInPage
import io.github.wilsonwan.whaleshark.protocol.validSignInState

private const val MAX_PAGE_BYTES = 16 * 1024
private const val MAX_ENDPOINT_BYTES = 2048

private val ownParameters =
    setOf(
        "response_type",
        "client_id",
        "redirect_uri",
        "state",
        "code_challenge",
        "code_challenge_method",
        "resource",
        "scope",
    )
private val refusedParameters =
    setOf(
        "code",
        "error",
        "client_secret",
        "code_verifier",
        "access_token",
        "refresh_token",
        "id_token",
        "grant_type",
        "response_mode",
        "request",
        "request_uri",
    )

private fun SecureAddress.safe(page: Boolean) =
    parameters.keys.all { name ->
        val lower = name.lowercase()
        lower !in refusedParameters && (lower !in ownParameters || page && lower == name)
    }

/** A sign-in page that may be opened. It has no text form, so that no log can hold the address. */
internal class McpAuthorization
private constructor(
    val address: String,
    val state: String,
    val issuer: String,
    val tokenEndpoint: String,
    val confirm: Boolean,
    val issuerExpected: Boolean,
) {
    companion object {
        /** Null when [page] is not safe to open or does not lead back to [redirect]. */
        fun check(page: McpSignInPage, redirect: String): McpAuthorization? {
            val address = SecureAddress.parse(page.authorizationUrl, MAX_PAGE_BYTES)
            val token = SecureAddress.parse(page.tokenEndpoint, MAX_ENDPOINT_BYTES)
            val issuer = SecureAddress.parse(page.issuer, MAX_ENDPOINT_BYTES)
            if (address == null || token == null || issuer == null || '?' in page.issuer)
                return null
            val asked = address.parameters
            val state = asked["state"]
            if (
                !address.safe(page = true) ||
                    !token.safe(page = false) ||
                    asked.getOrDefault("response_type", "code") != "code" ||
                    asked.getOrDefault("code_challenge_method", "S256") != "S256" ||
                    asked["redirect_uri"] != redirect ||
                    state == null ||
                    !validSignInState(state)
            )
                return null
            return McpAuthorization(
                page.authorizationUrl,
                state,
                page.issuer,
                page.tokenEndpoint,
                page.confirmClientSecret,
                page.issuerExpected,
            )
        }
    }
}
