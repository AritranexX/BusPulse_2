package com.buspulse.trip

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationAvailability
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import `in`.buspulse.coochbehar.R
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Trip-scoped foreground location service.
 *
 *  - started ONLY by the conductor's "Start Journey" (see BusTripPlugin); never at launch, never 24/7
 *  - START_STICKY + android:stopWithTask="false": keeps running when the app is swiped out of Recents, and is restarted
 *    from the saved trip if the system kills the process
 *  - reads FusedLocationProviderClient, ignores fixes worse than 35 m, writes compact updates straight to Firestore
 *  - the moment the bus is within 200 m of the final stop (or the conductor ends the trip) it writes status COMPLETED,
 *    stops the location updates, removes its notification and calls stopSelf(): nothing runs when no trip is live
 */
class BusLocationService : Service() {

    fun interface EventSink {
        fun emit(event: String, json: String)
    }

    companion object {
        private const val TAG = "BusLocationService"
        private const val CHANNEL_ID = "bp_trip_live"
        private const val NOTIFICATION_ID = 4107
        private const val LOCATION_INTERVAL_MS = 3_000L
        private const val ERROR_REPEAT_MS = 60_000L

        /** Id of the trip being tracked, or null when no trip is live. */
        @Volatile var activeTripId: String? = null

        /** Where events (fix, tripEnded, serviceError) go while the app UI is alive. */
        @Volatile var sink: EventSink? = null

        @Volatile private var instance: BusLocationService? = null

        /** Start tracking. Call from the foreground (the conductor tapping Start Journey). */
        fun start(context: Context, cfg: ServiceConfig) {
            val app = context.applicationContext
            TripPrefs(app).saveActive(cfg) // lets a restart with a null intent resume this trip
            activeTripId = cfg.params.tripId
            val intent = Intent(app, BusLocationService::class.java)
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(intent) else app.startService(intent)
        }

        /** The conductor ended the trip. Returns false when no trip was running. */
        fun requestEnd(): Boolean {
            val s = instance ?: return false
            s.finish(reached = false)
            return true
        }
    }

    private var cfg: ServiceConfig? = null
    private var engine: TripEngine? = null
    private var writer: FirestoreWriter? = null
    private var client: FusedLocationProviderClient? = null
    private var locationThread: HandlerThread? = null
    private var net: ExecutorService? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val finishing = AtomicBoolean(false)
    private val pending = AtomicReference<Update?>(null)
    private val main = Handler(Looper.getMainLooper())
    private val lastErrorAt = java.util.concurrent.ConcurrentHashMap<String, Long>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        createChannel()
    }

    /**
     * Called once for the start request, again for every duplicate start, and with a NULL intent when the system
     * restarts a killed START_STICKY service. The first thing, always, is to become a foreground service.
     */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val prefs = TripPrefs(this)
        val config = cfg ?: prefs.loadActive()
        enterForeground(buildNotification(config?.params?.plate))
        if (finishing.get()) return START_NOT_STICKY // the system refused to let us run in the foreground: enterForeground() aborted
        if (config == null) { // nothing to track (e.g. restart after the trip had already ended)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        if (cfg == null) {
            cfg = config
            activeTripId = config.params.tripId
            begin(config, prefs)
        }
        return START_STICKY
    }

    private fun begin(config: ServiceConfig, prefs: TripPrefs) {
        val p = config.params
        val resumeKm = maxOf(p.startKm, prefs.loadKm(p.tripId))
        engine = TripEngine(p.copy(startKm = resumeKm))
        writer = if (config.firebaseApiKey.isNotBlank() && config.firebaseProjectId.isNotBlank()) {
            Writers.create(this, config.firebaseApiKey, config.firebaseProjectId)
        } else null
        locationThread = HandlerThread("bp-location").also { it.start() }
        net = Executors.newSingleThreadExecutor()

        // deliver a COMPLETED write that an earlier trip could not send (no network at its destination)
        net?.execute { try { prefs.flushPending(applicationContext) } catch (e: Exception) { Log.w(TAG, "flushPending", e) } }

        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            abort("Location permission was removed. Allow location for BusPulse, then start the trip again.")
            return
        }
        startUpdates()
    }

    // ------------------------------------------------------------------ location

    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            for (loc in result.locations) onLocation(loc)
        }

        override fun onLocationAvailability(availability: LocationAvailability) {
            if (!availability.isLocationAvailable) reportError("gps", "GPS signal lost. Move to open sky; tracking continues.")
        }
    }

    private fun startUpdates() {
        val c = LocationServices.getFusedLocationProviderClient(this)
        client = c
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, LOCATION_INTERVAL_MS)
            .setMinUpdateIntervalMillis(1_000L)
            .setMinUpdateDistanceMeters(0f)
            .setWaitForAccurateLocation(false)
            .build()
        try {
            val looper = locationThread?.looper ?: Looper.getMainLooper()
            c.requestLocationUpdates(request, callback, looper)
                .addOnFailureListener { e -> abort("GPS could not start: ${e.message}") }
        } catch (e: SecurityException) {
            abort("Location permission was removed. Allow location for BusPulse, then start the trip again.")
        }
    }

    private fun stopUpdates() {
        try { client?.removeLocationUpdates(callback) } catch (e: Exception) { Log.w(TAG, "removeLocationUpdates", e) }
        client = null
    }

    private fun onLocation(loc: Location) {
        val e = engine ?: return
        if (finishing.get()) return
        val now = System.currentTimeMillis()
        val fix = Fix(
            lat = loc.latitude,
            lon = loc.longitude,
            accuracyM = if (loc.hasAccuracy()) loc.accuracy else null,
            speedMps = if (loc.hasSpeed()) loc.speed else null,
            timeMs = if (loc.time > 0) loc.time else now,
        )
        val out = e.onFix(fix, now) // accuracy filter, Doppler/delta speed, progress, 200 m arrival, write throttle
        if (!out.accepted) return
        sink?.emit(
            "fix",
            JSONObject().put("lat", fix.lat).put("lon", fix.lon).put("accuracy", (fix.accuracyM ?: 0f).toDouble())
                .put("speedKmh", e.speedKmh).put("ts", fix.timeMs).toString(),
        )
        if (out.completed) {
            finish(reached = true)
            return
        }
        out.write?.let { queueWrite(it) }
    }

    // ------------------------------------------------------------------ Firestore

    private fun queueWrite(update: Update) {
        val w = writer ?: return
        val c = cfg ?: return
        pending.set(update) // always the newest; an older queued one is simply replaced
        net?.execute {
            val u = pending.getAndSet(null) ?: return@execute
            withWakeLock {
                val r = w.patchTrip(c.params.districtId, c.params.tripId, u)
                if (r.ok) TripPrefs(applicationContext).saveKm(c.params.tripId, engine?.currentKm ?: 0.0)
                else if (!r.retryable) reportError("sync", "Live sync refused: ${r.message}")
                else reportError("net", "No internet: updates are kept and the newest is sent when it returns.")
            }
        }
    }

    /** Write COMPLETED with a few retries. */
    private fun deliverCompletion(w: FirestoreWriter, c: ServiceConfig, update: Update): Boolean {
        for (attempt in 0..2) {
            val r = w.patchTrip(c.params.districtId, c.params.tripId, update)
            if (r.ok) return true
            if (!r.retryable) return false
            try { Thread.sleep(1_500L * (attempt + 1)) } catch (e: InterruptedException) { return false }
        }
        return false
    }

    // ------------------------------------------------------------------ ending the trip

    /** Arrived (within 200 m of the final stop) or the conductor ended the trip. Safe to call more than once. */
    internal fun finish(reached: Boolean) {
        if (!finishing.compareAndSet(false, true)) return
        val e = engine
        val c = cfg
        pending.set(null)
        stopUpdates() // GPS is off from this moment
        val now = System.currentTimeMillis()
        val update = e?.completionUpdate(now, reached)
        val km = e?.currentKm ?: 0.0
        val executor = net
        val job = Runnable {
            var delivered = true
            val w = writer
            if (update != null && c != null && w != null) {
                delivered = withWakeLock { deliverCompletion(w, c, update) } ?: false
                if (!delivered) {
                    TripPrefs(applicationContext).savePending(c.params.districtId, c.params.tripId, km, now, c.firebaseApiKey, c.firebaseProjectId)
                }
            }
            val summary = JSONObject().put("tripId", c?.params?.tripId ?: "").put("reason", if (reached) "arrived" else "manual")
                .put("currentKm", km).put("ts", now).put("delivered", delivered).toString()
            main.post {
                val prefs = TripPrefs(applicationContext)
                prefs.clearActive()
                prefs.saveEnded(summary)
                sink?.emit("tripEnded", summary)
                activeTripId = null
                stopForeground(STOP_FOREGROUND_REMOVE) // remove the persistent notification
                stopSelf()
            }
        }
        if (executor != null) {
            executor.execute(job) // after any in-flight progress write, so COMPLETED is always the last word
            executor.shutdown()
        } else {
            job.run()
        }
    }

    /** The trip cannot be tracked (permission gone, GPS failed). The trip itself stays ACTIVE for the app to handle. */
    private fun abort(message: String) {
        if (!finishing.compareAndSet(false, true)) return
        stopUpdates()
        sink?.emit("serviceError", JSONObject().put("message", message).put("fatal", true).toString())
        TripPrefs(this).clearActive()
        activeTripId = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        stopUpdates()
        locationThread?.quitSafely()
        net?.shutdown()
        if (instance === this) instance = null
        super.onDestroy()
    }

    // ------------------------------------------------------------------ plumbing

    private fun reportError(key: String, message: String) {
        val now = System.currentTimeMillis()
        if (now - (lastErrorAt[key] ?: 0L) < ERROR_REPEAT_MS) return
        lastErrorAt[key] = now
        sink?.emit("serviceError", JSONObject().put("message", message).put("fatal", false).toString())
    }

    private fun <T> withWakeLock(block: () -> T): T? {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val lock = wakeLock ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "buspulse:trip-write").also { it.setReferenceCounted(false); wakeLock = it }
        lock.acquire(20_000L) // CPU stays awake just long enough for one network write
        return try { block() } finally { if (lock.isHeld) lock.release() }
    }

    private fun enterForeground(n: Notification) {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            else startForeground(NOTIFICATION_ID, n)
        } catch (e: Exception) { // e.g. location FGS not allowed to start right now
            Log.e(TAG, "startForeground failed", e)
            abort("Android would not allow the live-trip service to start (${e.javaClass.simpleName}). Open BusPulse and tap Start Journey again.")
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(CHANNEL_ID, "Live trip", NotificationManager.IMPORTANCE_LOW)
        ch.description = "Shown only while a BusPulse trip is live."
        ch.setShowBadge(false)
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(plate: String?): Notification {
        val label = plate?.takeIf { it.isNotBlank() } ?: "Bus"
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL_ID)
        else @Suppress("DEPRECATION") Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
        b.setSmallIcon(R.drawable.ic_stat_bus)
            .setContentTitle("BusPulse Trip Live · $label")
            .setContentText("Auto-stops at Final Destination")
            .setStyle(Notification.BigTextStyle().bigText("BusPulse Trip Live · $label — Auto-stops at Final Destination"))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(open)
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return b.build()
    }
}
