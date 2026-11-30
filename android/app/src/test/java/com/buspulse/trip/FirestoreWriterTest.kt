package com.buspulse.trip

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLDecoder

class FirestoreWriterTest {
    class Call(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

    class FakeHttp(private val script: (Call, Int) -> HttpResult) : Http {
        val calls = mutableListOf<Call>()
        override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpResult {
            val c = Call(method, url, headers, body)
            calls += c
            return script(c, calls.size)
        }
    }

    private val signUpOk = HttpResult(200, "{\"idToken\":\"ID1\",\"refreshToken\":\"RT1\",\"expiresIn\":\"3600\",\"localId\":\"x\"}")
    private val refreshOk = HttpResult(200, "{\"id_token\":\"ID2\",\"refresh_token\":\"RT2\",\"expires_in\":\"3600\"}")

    private val update = Update(listOf("currentKm" to V.D(12.34, 2), "speedKmh" to V.D(41.2, 1), "lastFixAt" to V.L(1_766_000_000_000L)))

    private fun router(c: Call, n: Int): HttpResult = when {
        c.url.contains("accounts:signUp") -> signUpOk
        c.url.contains("securetoken") -> refreshOk
        else -> HttpResult(200, "{}")
    }

    @Test fun firstWrite_signsUpAnonymouslyThenPatchesOnlyTheNamedFields() {
        val http = FakeHttp(::router)
        val w = FirestoreWriter("KEY", "my-proj", http)
        val r = w.patchTrip("coochbehar", "WB63A1234-lq2k3", update)
        assertTrue(r.message, r.ok)
        assertEquals(2, http.calls.size)
        assertEquals("POST", http.calls[0].method)
        assertEquals("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=KEY", http.calls[0].url)
        val patch = http.calls[1]
        assertEquals("PATCH", patch.method)
        assertEquals("Bearer ID1", patch.headers["Authorization"])
        assertTrue(patch.url, patch.url.startsWith("https://firestore.googleapis.com/v1/projects/my-proj/databases/(default)/documents/live_trips/coochbehar?"))
        val masks = patch.url.substringAfter("?").split("&").map { URLDecoder.decode(it.substringAfter("="), "UTF-8") }
        assertEquals(listOf("trips.`WB63A1234-lq2k3`.currentKm", "trips.`WB63A1234-lq2k3`.speedKmh", "trips.`WB63A1234-lq2k3`.lastFixAt"), masks)
        assertEquals(
            "{\"fields\":{\"trips\":{\"mapValue\":{\"fields\":{\"WB63A1234-lq2k3\":{\"mapValue\":{\"fields\":" +
                "{\"currentKm\":{\"doubleValue\":12.34},\"speedKmh\":{\"doubleValue\":41.2},\"lastFixAt\":{\"integerValue\":\"1766000000000\"}}}}}}}}}",
            patch.body,
        )
    }

    @Test fun secondWrite_reusesTheToken() {
        val http = FakeHttp(::router)
        val w = FirestoreWriter("KEY", "p", http)
        w.patchTrip("coochbehar", "T1", update)
        w.patchTrip("coochbehar", "T1", update)
        assertEquals(listOf("POST", "PATCH", "PATCH"), http.calls.map { it.method })
    }

    @Test fun expiredToken_isRefreshedNotSignedUpAgain() {
        var now = 1_000L
        val http = FakeHttp(::router)
        val w = FirestoreWriter("KEY", "p", http, clock = { now })
        w.patchTrip("coochbehar", "T1", update)
        now += 2 * 3600 * 1000L
        w.patchTrip("coochbehar", "T1", update)
        assertTrue(http.calls[2].url.contains("securetoken.googleapis.com"))
        assertTrue(http.calls[2].body!!.contains("grant_type=refresh_token&refresh_token=RT1"))
        assertEquals("Bearer ID2", http.calls[3].headers["Authorization"])
    }

    @Test fun a401_refreshesAndRetriesOnce() {
        val http = FakeHttp { c, _ ->
            if (c.method == "PATCH" && c.headers["Authorization"] == "Bearer ID1") HttpResult(401, "{\"error\":{\"message\":\"expired\"}}") else router(c, 0)
        }
        val r = FirestoreWriter("KEY", "p", http).patchTrip("coochbehar", "T1", update)
        assertTrue(r.message, r.ok)
        assertEquals("Bearer ID2", http.calls.last().headers["Authorization"])
    }

    @Test fun rulesRefusal_isReportedAndNotRetryable() {
        val http = FakeHttp { c, _ -> if (c.method == "PATCH") HttpResult(403, "{\"error\":{\"code\":403,\"message\":\"Missing or insufficient permissions.\",\"status\":\"PERMISSION_DENIED\"}}") else router(c, 0) }
        val r = FirestoreWriter("KEY", "p", http).patchTrip("coochbehar", "T1", update)
        assertFalse(r.ok)
        assertEquals(403, r.code)
        assertEquals("Missing or insufficient permissions.", r.message)
        assertFalse(r.retryable)
    }

    @Test fun anonymousSignInDisabled_saysSo() {
        val http = FakeHttp { c, _ -> if (c.url.contains("signUp")) HttpResult(400, "{\"error\":{\"code\":400,\"message\":\"ADMIN_ONLY_OPERATION\"}}") else router(c, 0) }
        val r = FirestoreWriter("KEY", "p", http).patchTrip("coochbehar", "T1", update)
        assertFalse(r.ok)
        assertTrue(r.message, r.message.contains("Anonymous sign-in is disabled"))
        assertEquals(1, http.calls.size) // never reaches Firestore
    }

    @Test fun noNetwork_isRetryable_serverErrorsToo() {
        val offline = FakeHttp { _, _ -> HttpResult(-1, "Unable to resolve host") }
        val r = FirestoreWriter("KEY", "p", offline).patchTrip("coochbehar", "T1", update)
        assertFalse(r.ok); assertTrue(r.retryable)
        val flaky = FakeHttp { c, _ -> if (c.method == "PATCH") HttpResult(503, "{\"error\":{\"message\":\"unavailable\"}}") else router(c, 0) }
        val r2 = FirestoreWriter("KEY", "p", flaky).patchTrip("coochbehar", "T1", update)
        assertTrue(r2.retryable)
        assertTrue(WriteResult(false, 429, "x").retryable)
    }

    @Test fun invalidIds_areRefusedBeforeAnyRequest() {
        val http = FakeHttp(::router)
        val w = FirestoreWriter("KEY", "p", http)
        assertFalse(w.patchTrip("Cooch Behar", "T1", update).ok)       // the rules only allow ^[a-z0-9_-]{1,40}$
        assertFalse(w.patchTrip("coochbehar", "a`b.c", update).ok)     // would break the field path
        assertFalse(w.patchTrip("coochbehar", "", update).ok)
        assertEquals(0, http.calls.size)
    }

    @Test fun extraHeaders_areSentOnEveryRequest() {
        val http = FakeHttp(::router)
        FirestoreWriter("KEY", "p", http, extraHeaders = mapOf("X-Android-Package" to "in.buspulse.coochbehar", "X-Android-Cert" to "AB12")).patchTrip("coochbehar", "T1", update)
        assertTrue(http.calls.all { it.headers["X-Android-Package"] == "in.buspulse.coochbehar" && it.headers["X-Android-Cert"] == "AB12" })
    }
}
