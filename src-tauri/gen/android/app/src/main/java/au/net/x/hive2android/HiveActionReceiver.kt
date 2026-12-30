package au.net.x.hive2android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import kotlin.concurrent.thread

/** Settle / Snooze buttons on a thread notification. Acts without opening the app. */
class HiveActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val root = intent.getStringExtra(HivePush.EXTRA_ROOT) ?: return
    val pending = goAsync()
    thread {
      try {
        val (ok, what) = when (intent.action) {
          HivePush.ACTION_SETTLE -> {
            val lastId = intent.getStringExtra(HivePush.EXTRA_LAST_ID).orEmpty()
            val lastAt = intent.getStringExtra(HivePush.EXTRA_LAST_AT).orEmpty()
            HivePush.settle(context, root, lastId, lastAt) to "settle"
          }
          HivePush.ACTION_SNOOZE -> HivePush.snoozeHour(context, root) to "snooze"
          else -> return@thread
        }
        if (ok) {
          NotificationManagerCompat.from(context).cancel(root, 1)
          NeedsYouWidget.refresh(context)
        } else HivePush.showFailure(context, root, what)
      } finally {
        pending.finish()
      }
    }
  }
}
