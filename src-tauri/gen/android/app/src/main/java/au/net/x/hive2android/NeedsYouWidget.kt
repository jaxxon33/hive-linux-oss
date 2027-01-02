package au.net.x.hive2android

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.text.format.DateFormat
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import java.io.File
import java.util.Date
import kotlin.concurrent.thread

/**
 * The "Needs you" home-screen widget. The page hands over each inbox it loads;
 * while Hive is closed a push, a notification button or Android's half-hourly
 * update reads hive-api with the paired device token.
 */
class NeedsYouWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    render(context)
    val pending = goAsync()
    thread {
      try {
        refresh(context)
      } finally {
        pending.finish()
      }
    }
  }

  companion object {
    private const val TAG = "NeedsYouWidget"

    private fun file(context: Context) = File(context.filesDir, "needs-you.json")

    private fun ids(context: Context): IntArray =
      AppWidgetManager.getInstance(context)?.getAppWidgetIds(ComponentName(context, NeedsYouWidget::class.java))
        ?: IntArray(0)

    @Synchronized
    private fun read(context: Context): NeedsYou? = try {
      NeedsYou.parse(file(context).readText())
    } catch (e: Exception) {
      null
    }

    /** Keep the newest inbox and show it. Null forgets it (disconnected, or another server). */
    @Synchronized
    fun save(context: Context, snapshot: NeedsYou?) {
      try {
        if (snapshot == null) file(context).delete() else file(context).writeText(snapshot.json())
      } catch (e: Exception) {
        Log.w(TAG, "cannot save the snapshot: $e")
      }
      render(context)
    }

    /** Read the inbox from hive-api. Blocking; does nothing without a widget on the home screen. */
    fun refresh(context: Context) {
      if (ids(context).isEmpty()) return
      val asked = System.currentTimeMillis()
      val (status, body) = HivePush.triage(context) ?: return render(context)
      when (status) {
        200 -> {
          val fresh = NeedsYou.parse(body, asked) ?: return render(context)
          // The page may have saved a newer one meanwhile.
          if ((read(context)?.fetchedAt ?: 0) <= asked) {
            save(context, fresh)
            if (fresh.items.isEmpty()) HivePush.clearNotifications(context)
          }
        }
        401, 403 -> save(context, null)
        else -> render(context)
      }
    }

    fun render(context: Context) {
      val ids = ids(context)
      if (ids.isEmpty()) return
      AppWidgetManager.getInstance(context).updateAppWidget(ids, views(context, read(context), System.currentTimeMillis()))
    }

    private fun views(context: Context, snapshot: NeedsYou?, now: Long): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.needs_you_widget)
      val top = snapshot?.top
      val at = snapshot?.let { "as of " + DateFormat.getTimeFormat(context).format(Date(it.fetchedAt)) }
      views.setTextViewText(R.id.needs_you_headline, snapshot?.headline ?: "Hive")
      line(views, R.id.needs_you_who, top?.let { t -> listOf(t.who, NeedsYou.wait(t.since, now)).filter { it.isNotEmpty() }.joinToString(" · ") })
      line(views, R.id.needs_you_text, top?.text)
      views.setTextViewText(R.id.needs_you_age, when {
        at == null -> "Open Hive to sync"
        snapshot.isStale(now) -> "Out of date, $at"
        else -> at
      })
      views.setOnClickPendingIntent(R.id.needs_you_widget, HivePush.openThread(context, top?.rootId, top?.channelId))
      return views
    }

    private fun line(views: RemoteViews, id: Int, text: String?) {
      views.setTextViewText(id, text ?: "")
      views.setViewVisibility(id, if (text.isNullOrEmpty()) View.GONE else View.VISIBLE)
    }
  }
}
