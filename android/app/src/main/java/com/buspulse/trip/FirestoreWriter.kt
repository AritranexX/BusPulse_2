package com.buspulse.trip

import java.io.IOException
import java.net.HttpURLConnection
import java.net.ProtocolException
import java.net.URL
import java.net.URLEncoder

/** Minimal HTTP seam so the writer is testable without a network. code = -1 means the request never completed. */
interface Http {
    fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpResult
}

data class HttpResult(val code: Int, val body: String)

class UrlConnectionHttp : Http {
    override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpResult {
        return try {
            exchange(method, url, headers, body, timeoutMs, null)
        } catch (e: ProtocolException) {
            // Some JVM HttpURLConnection implementations refuse PATCH: Google APIs accept POST + this override header.
            try {
                exchange("POST", url, headers, body, timeoutMs, method)
            } catch (e2: IOException) {
                HttpResult(-1, e2.message ?: "network error")
            }
        } catch (e: IOException) {
            HttpResult(-1, e.message ?: "network error")
        }
    }

    private fun exchange(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int, override: String?): HttpResult {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = timeoutMs
            c.readTimeout = timeoutMs
            headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
            if (override != null) c.setRequestProperty("X-HTTP-Method-Override", override)
            if (body != null) {
                c.doOutput = true
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = c.responseCode
            val stream = if (code >= 400) c.errorStream else c.inputStream
            return HttpResult(code, stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "")
        } finally {
            c.disconnect()
        }
    }
}

data class WriteResult(val ok: Boolean, val code: Int, val message: String) {
    /** Worth trying again later: no network, throttled, or a server error. A refused request (rules, key) is not. */
    val retryable: Boolean get() = !ok && (code < 0 || code == 429 || code >= 500)
}

/**
 * Writes one trip's live fields into `live_trips/{districtId}` over the Firestore REST API, so the native service needs
 * no Firebase SDK and no google-services.json: only the web app's public API key and project id.
 *
 *  - signs in anonymously (the app's Firestore rules require request.auth != null) and refreshes the token
 *  - PATCH with an updateMask touching ONLY trips.{tripId}.<those fields>, so the web app's other fields are untouched
 */
class FirestoreWriter(
    private val apiKey: String,
    private val projectId: String,
    private val http: Http,
    private val clock: () -> Long = System::currentTimeMillis,
    /** Extra headers, e.g. the Android package + signing certificate that an app-restricted API key requires. */
    private val extraHeaders: Map<String, String> = emptyMap(),
    private val timeoutMs: Int = 10_000,
) {
    private var idToken: String? = null
    private var refreshToken: String? = null
    private var expiresAt = 0L

    companion object {
        private val DISTRICT = Regex("^[a-z0-9_-]{1,40}$") // same pattern the Firestore rules enforce
        private val TRIP_ID = Regex("^[A-Za-z0-9_-]{1,80}$")
        fun documentUrl(projectId: String, districtId: String) =
            "https://firestore.googleapis.com/v1/projects/$projectId/databases/(default)/documents/live_trips/$districtId"

        /** updateMask.fieldPaths query: trips.`<id>`.<field> (backticks: ids contain '-'). */
        fun maskQuery(tripId: String, fields: List<String>): String =
            fields.joinToString("&") { f -> "updateMask.fieldPaths=" + URLEncoder.encode("trips.`$tripId`.$f", "UTF-8") }

        /** {"fields":{"trips":{"mapValue":{"fields":{"<id>":{"mapValue":{"fields":{...}}}}}}}} */
        fun body(tripId: String, update: Update): String =
            "{\"fields\":{\"trips\":{\"mapValue\":{\"fields\":{\"$tripId\":{\"mapValue\":{\"fields\":${update.firestoreFields()}}}}}}}}"

        private fun str(json: String, key: String): String? = Regex("\"" + Regex.escape(key) + "\"\\s*:\\s*\"([^\"]*)\"").find(json)?.groupValues?.get(1)
        private fun errorMessage(json: String): String = str(json, "message") ?: json.take(160)
    }

    private fun headers(extra: Map<String, String> = emptyMap()) =
        mapOf("Content-Type" to "application/json") + extraHeaders + extra

    /** Anonymous sign-up. Returns an error message, or null when a token was obtained. */
    private fun signUp(): String? {
        val r = http.send("POST", "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$apiKey", headers(), "{\"returnSecureToken\":true}", timeoutMs)
        if (r.code != 200) return when {
            r.code < 0 -> "no network (${r.body})"
            errorMessage(r.body).contains("OPERATION_NOT_ALLOWED") || errorMessage(r.body).contains("ADMIN_ONLY") -> "Anonymous sign-in is disabled in Firebase Authentication"
            else -> "sign-in refused (${r.code}): ${errorMessage(r.body)}"
        }
        return takeTokens(r.body, "idToken", "refreshToken", "expiresIn")
    }

    private fun refresh(): String? {
        val rt = refreshToken ?: return "no refresh token"
        val r = http.send(
            "POST", "https://securetoken.googleapis.com/v1/token?key=$apiKey",
            headers(mapOf("Content-Type" to "application/x-www-form-urlencoded")),
            "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(rt, "UTF-8"), timeoutMs,
        )
        if (r.code != 200) return "token refresh refused (${r.code})"
        return takeTokens(r.body, "id_token", "refresh_token", "expires_in")
    }

    private fun takeTokens(json: String, idKey: String, refreshKey: String, expKey: String): String? {
        val id = str(json, idKey) ?: return "no token in response"
        idToken = id
        str(json, refreshKey)?.let { refreshToken = it }
        expiresAt = clock() + ((str(json, expKey)?.toLongOrNull() ?: 3600L) - 60L).coerceAtLeast(30L) * 1000L
        return null
    }

    /** A valid token, refreshing or signing up as needed. Returns an error message when none can be had. */
    private fun ensureToken(force: Boolean = false): String? {
        if (!force && idToken != null && clock() < expiresAt) return null
        if (refreshToken != null && refresh() == null) return null
        idToken = null
        return signUp()
    }

    @Synchronized
    fun patchTrip(districtId: String, tripId: String, update: Update): WriteResult {
        if (!DISTRICT.matches(districtId) || !TRIP_ID.matches(tripId)) return WriteResult(false, -2, "invalid district or trip id")
        var authError = ensureToken()
        if (authError != null) return WriteResult(false, if (authError.startsWith("no network")) -1 else 401, authError)
        val url = documentUrl(projectId, districtId) + "?" + maskQuery(tripId, update.fieldNames)
        val payload = body(tripId, update)
        for (attempt in 0..1) {
            val r = http.send("PATCH", url, headers(mapOf("Authorization" to "Bearer $idToken")), payload, timeoutMs)
            if (r.code in 200..299) return WriteResult(true, r.code, "ok")
            if ((r.code == 401) && attempt == 0) { // expired / revoked token: get a fresh one and retry once
                authError = ensureToken(force = true)
                if (authError != null) return WriteResult(false, 401, authError)
                continue
            }
            return WriteResult(false, r.code, errorMessage(r.body).ifBlank { "HTTP ${r.code}" })
        }
        return WriteResult(false, 401, "unauthorised")
    }
}
