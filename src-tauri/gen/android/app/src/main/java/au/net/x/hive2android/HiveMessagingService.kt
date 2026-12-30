package au.net.x.hive2android

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** Receives hive-api's FCM data messages and new FCM tokens. */
class HiveMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    if (message.data.isEmpty()) return
    HivePush.show(this, message.data)
    NeedsYouWidget.refresh(this)
  }

  // Runs on a background thread, so registering here may block.
  override fun onNewToken(token: String) {
    HivePush.register(this, token)
  }
}
