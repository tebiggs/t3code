package expo.modules.t3screenrecording

import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val CONSENT_REQUEST_CODE = 7345

private class PendingConsent(val options: StartOptions, val promise: Promise)

class T3ScreenRecordingModule : Module() {
  private var pendingConsent: PendingConsent? = null
  private val emitState: () -> Unit = { sendEvent("onStateChange", ScreenRecordings.state()) }

  override fun definition() = ModuleDefinition {
    Name("T3ScreenRecording")
    Events("onStateChange")

    OnCreate { ScreenRecordings.listener = emitState }

    OnDestroy {
      if (ScreenRecordings.listener === emitState) ScreenRecordings.listener = null
    }

    OnActivityEntersForeground {
      val notifications = appContext.reactContext?.getSystemService(NotificationManager::class.java)
      notifications?.cancel(STOPPED_NOTIFICATION_ID)
    }

    Function("canDrawOverlays") { Settings.canDrawOverlays(requireContext()) }

    Function("openOverlaySettings") { openOverlaySettings() }

    Function("getState") { ScreenRecordings.state() }

    Function("takeFinishedRecording") { ScreenRecordings.takeFinished() }

    AsyncFunction("start") { options: StartOptions, promise: Promise ->
      requestConsent(options, promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") {
      ScreenRecordings.service?.stop("stopped")
      Unit
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, payload ->
      if (payload.requestCode == CONSENT_REQUEST_CODE) {
        startAfterConsent(payload.resultCode, payload.data)
      }
    }
  }

  private fun openOverlaySettings() {
    val context = requireContext()
    val app = Uri.parse("package:${context.packageName}")
    val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, app)
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    (appContext.currentActivity ?: context).startActivity(intent)
  }

  @Suppress("TooGenericExceptionCaught") // Clear the pending consent before rejecting.
  private fun requestConsent(options: StartOptions, promise: Promise) {
    val recording = ScreenRecordings.active != null || ScreenRecordings.request != null
    if (pendingConsent != null || recording) {
      promise.reject("busy", "A screen recording is already running.", null)
      return
    }
    val activity = appContext.throwingActivity
    val manager = activity.getSystemService(MediaProjectionManager::class.java)
    // Android 14 otherwise lets the user pick a single app, which would not follow them
    // between apps.
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
    } else {
      manager.createScreenCaptureIntent()
    }
    pendingConsent = PendingConsent(options, promise)
    try {
      activity.startActivityForResult(intent, CONSENT_REQUEST_CODE)
    } catch (error: Exception) {
      pendingConsent = null
      promise.reject("failed", error.message ?: "Screen capture is not available.", error)
    }
  }

  @Suppress("TooGenericExceptionCaught") // Clear the request before rejecting.
  private fun startAfterConsent(resultCode: Int, data: Intent?) {
    val pending = pendingConsent ?: return
    pendingConsent = null
    val promise = pending.promise
    if (resultCode != Activity.RESULT_OK || data == null) {
      promise.reject("cancelled", "Screen recording was cancelled.", null)
      return
    }
    ScreenRecordings.request = StartRequest(resultCode, data, pending.options) { error ->
      if (error == null) {
        promise.resolve(ScreenRecordings.state())
      } else {
        promise.reject("failed", error.message ?: "Screen recording could not start.", error)
      }
    }
    try {
      // Not startForegroundService: the app is in front here, and that call crashes the app
      // if the service then fails before it reaches startForeground.
      val context = requireContext()
      context.startService(Intent(context, ScreenRecordingService::class.java))
    } catch (error: Exception) {
      ScreenRecordings.request = null
      promise.reject("failed", error.message ?: "Screen recording could not start.", error)
    }
  }

  private fun requireContext(): Context = appContext.reactContext ?: error("The app is not active.")
}
