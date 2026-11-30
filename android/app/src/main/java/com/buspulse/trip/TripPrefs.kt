package com.buspulse.trip

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject
import java.security.MessageDigest

/** Trip parameters plus the Firebase web config the service needs to write to Firestore. */
data class ServiceConfig(val params: TripParams, val firebaseApiKey: String, val firebaseProjectId: String) {
    fun toJson(): String = JSONObject().apply {
        put("tripId", params.tripId)
        put("districtId", params.districtId)
        put("plate", params.plate)
        put("finalStopLat", params.finalStopLat)
        put("finalStopLng", params.finalStopLng)
        put("totalTripKm", params.totalTripKm)
        put("route", params.route ?: "")
        put("startKm", params.startKm)
        put("arrivalRadiusM", params.arrivalRadiusM)
        put("firebaseApiKey", firebaseApiKey)
        put("firebaseProjectId", firebaseProjectId)
    }.toString()

    companion object {
        fun fromJson(json: String): ServiceConfig? = try {
            val o = JSONObject(json)
            ServiceConfig(
                TripParams(
                    tripId = o.getString("tripId"),
                    districtId = o.getString("districtId"),
                    plate = o.optString("plate", ""),
                    finalStopLat = o.getDouble("finalStopLat"),
                    finalStopLng = o.getDouble("finalStopLng"),
                    totalTripKm = o.getDouble("totalTripKm"),
                    route = o.optString("route", "").ifBlank { null },
                    startKm = o.optDouble("startKm", 0.0),
                    arrivalRadiusM = o.optDouble("arrivalRadiusM", TripParams.DEFAULT_ARRIVAL_RADIUS_M),
                ),
                o.optString("firebaseApiKey", ""),
                o.optString("firebaseProjectId", ""),
            )
        } catch (e: Exception) {
            null
        }
    }
}

/**
 * Small on-device record that lets the trip survive the process being killed (sticky restart resumes it) and lets a
 * COMPLETED write that could not be delivered (no network at the destination) be retried later.
 */
class TripPrefs(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("bus_trip_service", Context.MODE_PRIVATE)

    fun saveActive(cfg: ServiceConfig) = sp.edit().putString("active", cfg.toJson()).apply()
    fun loadActive(): ServiceConfig? = sp.getString("active", null)?.let { ServiceConfig.fromJson(it) }
    fun clearActive() = sp.edit().remove("active").remove("km").apply()

    /** Progress is remembered so a restarted service never reports the bus going backwards. */
    fun saveKm(tripId: String, km: Double) = sp.edit().putString("km", "$tripId|$km").apply()
    fun loadKm(tripId: String): Double {
        val v = sp.getString("km", null) ?: return 0.0
        val parts = v.split("|")
        return if (parts.size == 2 && parts[0] == tripId) parts[1].toDoubleOrNull() ?: 0.0 else 0.0
    }

    /** The last trip this service ended, kept until the app has seen it (the app may have been closed at the time). */
    fun saveEnded(json: String) = sp.edit().putString("ended", json).apply()
    fun loadEnded(): String? = sp.getString("ended", null)
    fun clearEnded() = sp.edit().remove("ended").apply()

    /** A COMPLETED update that could not be delivered yet. */
    fun savePending(districtId: String, tripId: String, currentKm: Double, completedAt: Long, apiKey: String, projectId: String) {
        val o = JSONObject().put("districtId", districtId).put("tripId", tripId).put("currentKm", currentKm)
            .put("completedAt", completedAt).put("apiKey", apiKey).put("projectId", projectId)
        sp.edit().putString("pending", o.toString()).apply()
    }

    /** Try to deliver a saved COMPLETED update. Returns true when nothing is left pending. Call off the main thread. */
    fun flushPending(context: Context): Boolean {
        val raw = sp.getString("pending", null) ?: return true
        val o = try { JSONObject(raw) } catch (e: Exception) { sp.edit().remove("pending").apply(); return true }
        val update = Update(
            listOf(
                "status" to V.S("COMPLETED"),
                "currentKm" to V.D(o.optDouble("currentKm", 0.0), 2),
                "speedKmh" to V.D(0.0, 0),
                "completedAt" to V.L(o.optLong("completedAt")),
                "updatedAt" to V.L(System.currentTimeMillis()),
            ),
        )
        val r = Writers.create(context, o.getString("apiKey"), o.getString("projectId")).patchTrip(o.getString("districtId"), o.getString("tripId"), update)
        if (r.ok || !r.retryable) sp.edit().remove("pending").apply() // delivered, or permanently refused: do not retry forever
        return r.ok || !r.retryable
    }
}

/** Builds the Firestore writer with the headers an API key restricted to this Android app expects. */
object Writers {
    fun create(context: Context, apiKey: String, projectId: String): FirestoreWriter =
        FirestoreWriter(apiKey, projectId, UrlConnectionHttp(), extraHeaders = headers(context))

    private fun headers(context: Context): Map<String, String> {
        val h = linkedMapOf("Referer" to "https://localhost/", "X-Android-Package" to context.packageName)
        certSha1(context)?.let { h["X-Android-Cert"] = it }
        return h
    }

    @Suppress("DEPRECATION")
    private fun certSha1(context: Context): String? = try {
        val pm = context.packageManager
        val sig = if (Build.VERSION.SDK_INT >= 28) {
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo?.apkContentsSigners?.firstOrNull()
        } else {
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES).signatures?.firstOrNull()
        }
        sig?.let { s -> MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { b -> "%02X".format(b) } }
    } catch (e: Exception) {
        null
    }
}
