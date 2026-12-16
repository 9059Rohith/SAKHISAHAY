package in.sakhisahay.sos;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public final class SosMessaging extends FirebaseMessagingService {
    static final String CHANNEL = "trusted_contact_sos";
    static void channel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Emergency SOS alerts", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Audible SOS alerts from your trusted contacts");
        channel.enableVibration(true);
        channel.setSound(Uri.parse("android.resource://"+context.getPackageName()+"/raw/sakhi_sos"),
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT).build());
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }
    private static String digest(String code) {
        try {
            byte[] bytes=java.security.MessageDigest.getInstance("SHA-256").digest(code.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex=new StringBuilder();
            for(byte b:bytes) hex.append(String.format(java.util.Locale.ROOT,"%02x",b));
            return hex.toString();
        } catch(java.security.NoSuchAlgorithmException e){throw new AssertionError(e);}
    }
    @Override public void onMessageReceived(RemoteMessage incoming) {
        Map<String,String> data = incoming.getData();
        String id = data.get("id");
        String code = getSharedPreferences("receiver",0).getString("code","");
        if (code.isEmpty() || !(code.equals(data.get("pair")) || digest(code).equals(data.get("pair_hash"))) || id == null || !id.matches("[0-9a-f]{24}")) return;
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        channel(this);
        String token = data.get("tracking");
        boolean hasMap = token != null && token.matches("sos-[0-9a-f]{24}-[0-9a-f]{64}");
        Intent view = new Intent(this,MainActivity.class).putExtra("tracking",hasMap ? token : "")
            .setAction("in.sakhisahay.sos.VIEW."+id).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent open = PendingIntent.getActivity(this,0,view,flags);
        String body = data.get("message");
        if (hasMap) body += "\nTap to view live location.";
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this,CHANNEL) :
            new Notification.Builder(this).setPriority(Notification.PRIORITY_HIGH)
                .setSound(Uri.parse("android.resource://"+getPackageName()+"/raw/sakhi_sos")).setVibrate(new long[]{0,300,150,300});
        Notification.Builder note = builder
            .setSmallIcon(R.drawable.lotus).setContentTitle("SOS from " + data.get("name"))
            .setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
            .setCategory(Notification.CATEGORY_MESSAGE).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true);
        if (hasMap) note.addAction(new Notification.Action.Builder(null,"Live location",open).build());
        String phone = data.get("phone");
        if (phone != null && phone.matches("[6-9][0-9]{9}")) {
            Intent dial = new Intent(Intent.ACTION_DIAL,Uri.parse("tel:+91"+phone));
            note.addAction(new Notification.Action.Builder(null,"Call back",PendingIntent.getActivity(this,0,dial,flags)).build());
        }
        getSystemService(NotificationManager.class).notify(id,1,note.build());
    }
}
