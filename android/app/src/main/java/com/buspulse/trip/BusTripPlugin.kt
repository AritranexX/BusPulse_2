package com.buspulse.trip

import android.Manifest
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONException

/**
 * Bridge between the web app and the native trip service ("BusTrip" in JavaScript).
 *
 *  Permissions (asked one by one by the first-launch onboarding): location, "Allow all the time", notifications,
 *  battery-optimisation exemption.
 *  Trip: startTrip (Start Journey), stopTrip (End Trip), getTripState, flushPending, and the events
 *  `fix`, `tripEnded`, `serviceError`.
 */
@CapacitorPlugin(
    name = "BusTrip",
    permissions = [
        Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION], alias = "location"),
        Permission(strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION], alias = "background"),
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    ],
)
class BusTripPlugin : Plugin() {

    override fun load() {
        BusLocationService.sink = BusLocationService.EventSink { event, json ->
            try {
                notifyListeners(event, JSObject(json))
            } catch (e: JSONException) {
                // an unparseable event is dropped; the trip itself is unaffected
            }
        }
    }

    override fun handleOnDestroy() {
        BusLocationService.sink = null // the service keeps running; it just has no UI to talk to
    }

    // ------------------------------------------------------------------ permission state

    private fun granted(permission: String) = context.checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED

    private fun notificationsAllowed(): Boolean {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val runtime = Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS)
        return runtime && nm.areNotificationsEnabled()
    }

    private fun batteryExempt(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    private fun state(): JSObject {
        val fine = granted(Manifest.permission.ACCESS_FINE_LOCATION)
        // Below Android 10 foreground location already includes "all the time"
        val background = fine && (Build.VERSION.SDK_INT < 29 || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION))
        return JSObject()
            .put("fineLocation", fine)
            .put("backgroundLocation", background)
            .put("notifications", notificationsAllowed())
            .put("batteryOptimizationExempt", batteryExempt())
            .put("sdk", Build.VERSION.SDK_INT)
    }

    @PluginMethod
    fun checkTripPermissions(call: PluginCall) = call.resolve(state())

    // Android shows ONE permission dialog at a time and (11+) will not combine foreground and background location,
    // so the app asks in this order: location -> all the time -> notifications -> battery.

    @PluginMethod
    fun requestLocationPermission(call: PluginCall) {
        if (granted(Manifest.permission.ACCESS_FINE_LOCATION)) call.resolve(state())
        else requestPermissionForAlias("location", call, "afterPermission")
    }

    @PluginMethod
    fun requestBackgroundLocationPermission(call: PluginCall) {
        when {
            !granted(Manifest.permission.ACCESS_FINE_LOCATION) -> call.reject("Allow location first.", "LOCATION_FIRST")
            Build.VERSION.SDK_INT < 29 || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION) -> call.resolve(state())
            // On Android 11+ this opens the app's location settings page, where "Allow all the time" is chosen
            else -> requestPermissionForAlias("background", call, "afterPermission")
        }
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        when {
            Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS) -> requestPermissionForAlias("notifications", call, "afterPermission")
            !notificationsAllowed() -> { // switched off in system settings
                openSettings(Settings.ACTION_APP_NOTIFICATION_SETTINGS, call)
                call.resolve(state())
            }
            else -> call.resolve(state())
        }
    }

    @PermissionCallback
    fun afterPermission(call: PluginCall) = call.resolve(state())

    @PluginMethod
    fun requestBatteryExemption(call: PluginCall) {
        if (batteryExempt()) {
            call.resolve(state())
            return
        }
        val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + context.packageName))
        try {
            startActivityForResult(call, direct, "afterBattery")
        } catch (e: ActivityNotFoundException) { // some phones lack the one-tap dialog: open the list instead
            startActivityForResult(call, Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), "afterBattery")
        }
    }

    @ActivityCallback
    fun afterBattery(call: PluginCall?, result: ActivityResult) {
        call?.resolve(state()) // the result code is unreliable: the real answer is isIgnoringBatteryOptimizations()
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        openSettings(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, call)
        call.resolve(state())
    }

    private fun openSettings(action: String, call: PluginCall) {
        val i = Intent(action).apply {
            if (action == Settings.ACTION_APP_NOTIFICATION_SETTINGS) putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            else data = Uri.parse("package:" + context.packageName)
        }
        try { activity.startActivity(i) } catch (e: ActivityNotFoundException) { call.reject("Could not open settings") }
    }

    // ------------------------------------------------------------------ trip

    private val idPattern = Regex("^[A-Za-z0-9_-]{1,80}$")

    @PluginMethod
    fun startTrip(call: PluginCall) {
        val tripId = call.getString("tripId")
        val districtId = call.getString("districtId")
        val lat = call.getDouble("finalStopLat")
        val lng = call.getDouble("finalStopLng")
        val km = call.getDouble("totalTripKm")
        if (tripId == null || districtId == null || lat == null || lng == null || km == null || !idPattern.matches(tripId) || !(km > 0)) {
            call.reject("tripId, districtId, finalStopLat, finalStopLng and totalTripKm are required.", "BAD_ARGS")
            return
        }
        if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
            call.reject("Location permission is not granted.", "LOCATION_PERMISSION")
            return
        }
        val running = BusLocationService.activeTripId
        if (running != null) {
            if (running == tripId) call.resolve(JSObject().put("running", true).put("alreadyRunning", true))
            else call.reject("Another trip is already live. End it first.", "TRIP_ALREADY_RUNNING")
            return
        }
        val cfg = ServiceConfig(
            TripParams(
                tripId = tripId,
                districtId = districtId,
                plate = call.getString("plate", "") ?: "",
                finalStopLat = lat,
                finalStopLng = lng,
                totalTripKm = km,
                route = call.getString("route"),
                startKm = call.getDouble("startKm", 0.0) ?: 0.0,
                arrivalRadiusM = call.getDouble("arrivalRadiusM", TripParams.DEFAULT_ARRIVAL_RADIUS_M) ?: TripParams.DEFAULT_ARRIVAL_RADIUS_M,
            ),
            call.getString("firebaseApiKey", "") ?: "",
            call.getString("firebaseProjectId", "") ?: "",
        )
        try {
            TripPrefs(context).clearEnded()
            BusLocationService.start(context, cfg)
            call.resolve(JSObject().put("running", true).put("alreadyRunning", false))
        } catch (e: Exception) {
            BusLocationService.activeTripId = null
            call.reject("Could not start the live-trip service: ${e.message}", "START_FAILED")
        }
    }

    @PluginMethod
    fun stopTrip(call: PluginCall) {
        val wasRunning = BusLocationService.requestEnd()
        call.resolve(JSObject().put("wasRunning", wasRunning))
    }

    @PluginMethod
    fun getTripState(call: PluginCall) {
        val out = JSObject().put("running", BusLocationService.activeTripId != null)
        BusLocationService.activeTripId?.let { out.put("tripId", it) }
        TripPrefs(context).loadEnded()?.let {
            try { out.put("lastEnded", JSObject(it)) } catch (e: JSONException) { /* ignore a corrupt record */ }
        }
        call.resolve(out)
    }

    /** The app has handled the last ended-trip record. */
    @PluginMethod
    fun acknowledgeEnded(call: PluginCall) {
        TripPrefs(context).clearEnded()
        call.resolve()
    }

    /** Re-send a COMPLETED update that could not be delivered when the trip ended offline. */
    @PluginMethod
    fun flushPending(call: PluginCall) {
        Thread {
            val done = try { TripPrefs(context).flushPending(context) } catch (e: Exception) { false }
            call.resolve(JSObject().put("done", done))
        }.start()
    }
}
