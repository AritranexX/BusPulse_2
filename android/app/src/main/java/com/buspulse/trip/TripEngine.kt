package com.buspulse.trip

import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/** Everything the service needs to run one trip. Sent by the app when the conductor taps Start Journey. */
data class TripParams(
    val tripId: String,
    val districtId: String,
    val plate: String,
    val finalStopLat: Double,
    val finalStopLng: Double,
    val totalTripKm: Double,
    /** Road path as one encoded-polyline string (same as Trip.route). Blank = progress from the distance to the final stop. */
    val route: String? = null,
    /** Road km already covered (non-zero when a trip is resumed). */
    val startKm: Double = 0.0,
    /** The bus is "at the final destination" inside this radius. */
    val arrivalRadiusM: Double = DEFAULT_ARRIVAL_RADIUS_M,
) {
    companion object {
        const val DEFAULT_ARRIVAL_RADIUS_M = 200.0
    }
}

/** One raw location reading. `speedMps`/`accuracyM` are null when the OS did not provide them. */
data class Fix(val lat: Double, val lon: Double, val accuracyM: Float?, val speedMps: Float?, val timeMs: Long)

/** A typed field value, so the same update can be rendered as compact JSON or as Firestore REST JSON. */
sealed class V {
    data class D(val v: Double, val decimals: Int) : V()
    data class L(val v: Long) : V()
    data class S(val v: String) : V()
}

/**
 * The fields written into `live_trips/{districtId}.trips.{tripId}`. Same field names as the web app's Trip, so
 * commuters read them with no changes. Kept tiny: a live position update is ~120 bytes of compact JSON.
 */
class Update(val fields: List<Pair<String, V>>) {
    private fun text(v: V): String = when (v) {
        is V.D -> String.format(Locale.ROOT, "%.${v.decimals}f", v.v)
        is V.L -> v.v.toString()
        is V.S -> "\"" + v.v.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
    }

    /** Compact JSON of the values, e.g. {"currentKm":12.34,"speedKmh":41.2,...}. Its size is the "update size". */
    fun compactJson(): String = fields.joinToString(",", "{", "}") { (k, v) -> "\"$k\":${text(v)}" }

    /** The same fields as Firestore REST typed values: {"currentKm":{"doubleValue":12.34},...}. */
    fun firestoreFields(): String = fields.joinToString(",", "{", "}") { (k, v) ->
        val typed = when (v) {
            is V.D -> "{\"doubleValue\":${text(v)}}"
            is V.L -> "{\"integerValue\":\"${v.v}\"}"
            is V.S -> "{\"stringValue\":${text(v)}}"
        }
        "\"$k\":$typed"
    }

    val fieldNames: List<String> get() = fields.map { it.first }
}

/**
 * The decision logic of the foreground service, pure and unit-tested. Feed it GPS fixes; it says what to do.
 *
 *  - ignores fixes worse than 35 m accuracy
 *  - speed: the Doppler reading (location.speed * 3.6), or distance / time between fixes when the OS has none
 *  - progress: the fix is projected onto the road (monotonic), like the web app
 *  - completes the instant a fix is within 200 m (Haversine) of the final stop
 *  - hands back a compact update to send at most every 5 s
 */
class TripEngine(
    val params: TripParams,
    private val maxAccuracyM: Double = MAX_ACCURACY_M,
    private val writeGapMs: Long = WRITE_GAP_MS,
) {
    companion object {
        const val MAX_ACCURACY_M = 35.0
        const val WRITE_GAP_MS = 5_000L
        /** A fix this far from the stored road does not move progress (wrong trip / far from the road). */
        const val OFF_ROAD_M = 400.0
        private const val MOVE_EPS_KM = 0.015
    }

    class Outcome(val accepted: Boolean, val reason: String?, val completed: Boolean, val write: Update?)

    private val line: TripMath.Line? =
        params.route?.takeIf { it.isNotBlank() }?.let { TripMath.decodePolyline(it) }?.takeIf { it.size >= 2 }
    private val scale: Double =
        line?.let { if (it.lengthKm > 0 && params.totalTripKm > 0) params.totalTripKm / it.lengthKm else TripMath.ROAD_CIRCUITY }
            ?: TripMath.ROAD_CIRCUITY

    var currentKm: Double = max(0.0, min(params.startKm, params.totalTripKm)); private set
    var speedKmh: Double = 0.0; private set
    var lat: Double? = null; private set
    var lon: Double? = null; private set
    var lastFixAt: Long? = null; private set
    var lastMoveAt: Long? = null; private set
    var completed: Boolean = false; private set

    private var prev: Fix? = null
    private var lastWriteAt: Long? = null

    fun onFix(fix: Fix, nowMs: Long): Outcome {
        if (completed) return Outcome(false, "completed", true, null)
        if (!fix.lat.isFinite() || !fix.lon.isFinite()) return Outcome(false, "invalid", false, null)
        val acc = fix.accuracyM
        // a missing or NaN accuracy fails the comparison too: an unknown-quality fix is not trusted
        if (acc == null || !(acc <= maxAccuracyM)) return Outcome(false, "accuracy", false, null)

        val v = speedFor(fix)
        val before = currentKm
        val hadPrev = prev != null // the very first fix is a position, not a movement: progress jumping from 0 to it is not driving
        prev = fix
        lat = fix.lat
        lon = fix.lon
        lastFixAt = fix.timeMs

        // Auto-stop: within the arrival radius of the final stop (checked on every accepted fix)
        if (TripMath.haversineM(fix.lat, fix.lon, params.finalStopLat, params.finalStopLng) <= params.arrivalRadiusM) {
            completed = true
            currentKm = params.totalTripKm
            speedKmh = 0.0
            return Outcome(true, null, true, null)
        }

        val km = progressKm(fix)
        if (km > currentKm) currentKm = round2(km)
        speedKmh = v
        if ((hadPrev && currentKm - before >= MOVE_EPS_KM) || v >= 5.0) lastMoveAt = fix.timeMs

        val due = lastWriteAt == null || nowMs - lastWriteAt!! >= writeGapMs
        if (!due) return Outcome(true, null, false, null)
        lastWriteAt = nowMs
        return Outcome(true, null, false, progressUpdate())
    }

    /** Doppler speed when the OS has it, else distance over time since the previous accepted fix. */
    private fun speedFor(fix: Fix): Double {
        val doppler = fix.speedMps
        var v = when {
            doppler != null && doppler.isFinite() && doppler >= 0f -> doppler * 3.6
            else -> {
                val p = prev
                val dtS = if (p == null) 0.0 else (fix.timeMs - p.timeMs) / 1000.0
                if (p != null && dtS >= 0.5) TripMath.haversineM(p.lat, p.lon, fix.lat, fix.lon) / dtS * 3.6 else speedKmh
            }
        }
        v = v.coerceIn(0.0, 120.0)
        if (v < 2.0) v = 0.0
        return round1(v)
    }

    private fun progressKm(fix: Fix): Double {
        val l = line
        if (l != null) {
            val proj = TripMath.project(l, fix.lat, fix.lon)
            if (proj.offM > OFF_ROAD_M) return currentKm // off the road: position is reported, progress is paused
            return min(params.totalTripKm, proj.alongKm * scale)
        }
        val left = TripMath.haversineKm(fix.lat, fix.lon, params.finalStopLat, params.finalStopLng) * TripMath.ROAD_CIRCUITY
        return (params.totalTripKm - left).coerceIn(0.0, params.totalTripKm)
    }

    private fun progressUpdate(): Update {
        val f = mutableListOf<Pair<String, V>>(
            "currentKm" to V.D(currentKm, 2),
            "speedKmh" to V.D(speedKmh, 1),
            "lat" to V.D(lat ?: 0.0, 5),
            "lon" to V.D(lon ?: 0.0, 5),
            "lastFixAt" to V.L(lastFixAt ?: 0L),
        )
        lastMoveAt?.let { f += "lastMoveAt" to V.L(it) }
        return Update(f)
    }

    /**
     * The final write. `reached` = the bus arrived (km snaps to the full trip); otherwise the conductor ended it
     * (km stays where the bus really was). Either way the trip is COMPLETED and marked as updated now.
     */
    fun completionUpdate(nowMs: Long, reached: Boolean): Update {
        completed = true
        if (reached) currentKm = params.totalTripKm
        return Update(
            listOf(
                "status" to V.S("COMPLETED"),
                "currentKm" to V.D(currentKm, 2),
                "speedKmh" to V.D(0.0, 0),
                "completedAt" to V.L(nowMs),
                "updatedAt" to V.L(nowMs),
            ),
        )
    }

    private fun round2(x: Double) = round(x * 100) / 100
    private fun round1(x: Double) = round(x * 10) / 10
}
