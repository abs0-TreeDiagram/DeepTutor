package org.deeptutor.lite

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Keep explicit network transfers visible while a learner switches apps.
 * Only count operations belonging to the local process. Never restart a paid request. */
class TransferService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val channel = NotificationChannel("transfer", "正在学习", NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val open = Intent(this,MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val notice = NotificationCompat.Builder(this,channel.id)
            .setSmallIcon(R.drawable.book).setOngoing(true).setOnlyAlertOnce(true)
            .setContentTitle("DeepTutor Lite")
            .setContentText("正在接收模型回复或处理教材，点此查看进度。")
            .setContentIntent(PendingIntent.getActivity(this,1,open,PendingIntent.FLAG_IMMUTABLE))
            .build()
        try {
            val type = if (android.os.Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
            ServiceCompat.startForeground(this,9001,notice,type)
            if (running == 0) stopSelf(startId)
        } catch (_: RuntimeException) {
            // Background starts may be rejected as the screen is being locked.
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }

    companion object {
        private var running = 0

        suspend fun <T> during(app: TutorServices, block: suspend () -> T): T =
            withContext(Dispatchers.Main.immediate) {
                val ctx = app.context
                val service = Intent(ctx,TransferService::class.java)
                val track = app.notify && (app.visible || running != 0)
                if (track && running++ == 0) {
                    try { ctx.startForegroundService(service) }
                    catch (_: RuntimeException) { app.toast("系统未允许后台任务，请保持应用在前台。") }
                }
                try { block() } finally {
                    if (track && --running == 0) ctx.stopService(service)
                }
            }
    }
}
