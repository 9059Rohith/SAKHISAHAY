package in.sakhisahay.sos;

import android.Manifest;
import android.speech.RecognizerIntent;
import android.speech.tts.TextToSpeech;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.Toast;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.JSONObject;
import java.util.Collections;
import java.util.UUID;

public final class MainActivity extends Activity {
    static final String ORIGIN = "https://sakhisahay-9059.vercel.app";
    private WebView site;
    private TextToSpeech speaker;
    private boolean speakerReady;
    private GeolocationPermissions.Callback geo;
    private String geoOrigin;
    private boolean trusted(Uri u) {
        return "https".equals(u.getScheme()) && "sakhisahay-9059.vercel.app".equals(u.getHost()) && (u.getPort()==-1 || u.getPort()==443);
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        SosMessaging.channel(this);
        site = new WebView(this);
        android.widget.FrameLayout frame = new android.widget.FrameLayout(this);
        frame.setBackgroundColor(0xff302637);
        frame.addView(site);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().getInsetsController().setSystemBarsAppearance(0,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets space = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(space.left, space.top, space.right, space.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        frame.requestApplyInsets();
        WebSettings settings=site.getSettings();
        settings.setUserAgentString(settings.getUserAgentString()+" SakhiSahayAndroid/1.2.2");
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setGeolocationEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        site.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest req) {
                Uri u=req.getUrl();
                if (trusted(u)) return false;
                String scheme=u.getScheme();
                if (req.isForMainFrame() && ("https".equals(scheme)||"tel".equals(scheme)||"sms".equals(scheme)||"mailto".equals(scheme))) {
                    try {startActivity(new Intent("tel".equals(scheme)?Intent.ACTION_DIAL:Intent.ACTION_VIEW,u));}
                    catch(ActivityNotFoundException e){Toast.makeText(MainActivity.this,"No app available for this action",Toast.LENGTH_SHORT).show();}
                }
                return true;
            }
        });
        site.setWebChromeClient(new WebChromeClient(){
            @Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback cb){
                if(!trusted(Uri.parse(origin))){cb.invoke(origin,false,false);return;}
                if(checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED){cb.invoke(origin,true,false);return;}
                geo=cb;geoOrigin=origin;
                requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION},2);
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(site,"SakhiPhone",Collections.singleton(ORIGIN),(view,message,origin,main,reply)->{
                if(!main || !trusted(origin)) return;
                String action=message.getData();
                if ("dictate:en".equals(action) || "dictate:kn".equals(action)) {
                    Intent mic = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    mic.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    mic.putExtra(RecognizerIntent.EXTRA_LANGUAGE, action.endsWith("kn") ? "kn-IN" : "en-IN");
                    try { startActivityForResult(mic, 3); }
                    catch (ActivityNotFoundException e) { emit("voiceError","No speech recognizer is installed."); }
                } else if ("stopSpeech".equals(action)) {
                    if (speaker != null) speaker.stop();
                } else if (action != null && (action.startsWith("speak:en:") || action.startsWith("speak:kn:"))) {
                    if (!speakerReady || speaker.setLanguage(java.util.Locale.forLanguageTag(action.startsWith("speak:kn:") ? "kn-IN" : "en-IN")) < 0) {
                        emit("voiceError", "A voice for this language is unavailable on this phone.");
                    } else if (speaker.speak(action.substring(9, Math.min(action.length(), 4009)), TextToSpeech.QUEUE_FLUSH, null, "reply") == TextToSpeech.ERROR) {
                        emit("voiceError","Playback unavailable.");
                    }
                } else if ("register".equals(action)){
                    if (Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},1);
                    } else registration();
                } else if(action!=null && action.matches("paired:[A-F0-9]{16}")){
                    getSharedPreferences("receiver",0).edit().putString("code",action.substring(7)).apply();
                } else if("disable".equals(action)){
                    getSharedPreferences("receiver",0).edit().remove("code").apply();
                    getSystemService(android.app.NotificationManager.class).cancelAll();
                }
            });
        }
        speaker = new TextToSpeech(this, status -> speakerReady = status == TextToSpeech.SUCCESS);
        open(getIntent());
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request,result,data);
        if (request != 3) return;
        java.util.List<String> words = result == RESULT_OK && data != null ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
        emit("dictation", words == null || words.isEmpty() ? "" : words.get(0));
    }
    @Override protected void onDestroy() {
        if (speaker != null) { speaker.stop(); speaker.shutdown(); }
        super.onDestroy();
    }
    private void registration(){
        if (!getSystemService(android.app.NotificationManager.class).areNotificationsEnabled()){
            emit("error","Enable SakhiSahay notifications in Android Settings.");return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task->{
            if(!task.isSuccessful()){emit("error","Could not register for push. Check the internet and Google Play services, then retry.");return;}
            SharedPreferences pref=getSharedPreferences("receiver",0);
            String device=pref.getString("device",null);
            if(device==null){device=UUID.randomUUID().toString();pref.edit().putString("device",device).apply();}
            try {
                JSONObject data=new JSONObject().put("device",device).put("token",task.getResult());
                emit("registration",data);
            } catch(org.json.JSONException ignored){emit("error","Could not register this phone.");}
        });
    }
    private void emit(String event,Object value){
        if(isDestroyed() || site.getUrl()==null || !trusted(Uri.parse(site.getUrl())))return;
        try{
            JSONObject payload=new JSONObject().put("event",event).put("value",value);
            site.evaluateJavascript("window.dispatchEvent(new CustomEvent('sakhiphone',{detail:"+payload+"}))",null);
        }catch(org.json.JSONException ignored){}
    }
    private void open(Intent intent){
        String token=intent.getStringExtra("tracking");
        site.loadUrl(ORIGIN+(token!=null && token.matches("sos-[0-9a-f]{24}-[0-9a-f]{64}")?"/share/"+token:"/dashboard"));
    }
    @Override protected void onNewIntent(Intent intent){super.onNewIntent(intent);setIntent(intent);open(intent);}
    @Override public void onRequestPermissionsResult(int request,String[] names,int[] grants){
        super.onRequestPermissionsResult(request,names,grants);
        if(request==1){if(grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED)registration();else emit("error","Notification permission was declined.");}
        if(request==2 && geo!=null){geo.invoke(geoOrigin,checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED,false);geo=null;}
    }
    @Override public void onBackPressed(){if(site.canGoBack())site.goBack();else super.onBackPressed();}
}
