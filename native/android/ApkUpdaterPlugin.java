package eg.priceapp.compare;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {

    private BroadcastReceiver receiver = null;

    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url");
        final String filename = call.getString("filename", "price-app-update.apk");
        if (url == null || url.isEmpty()) {
            call.reject("url required");
            return;
        }
        try {
            final DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle("تحديث تطبيق الأسعار");
            req.setDescription("تنزيل التحديث");
            req.setMimeType("application/vnd.android.package-archive");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
            final long id = dm.enqueue(req);
            Log.i("DIAG", "UPDATE download enqueued id=" + id + " url=" + url);

            if (receiver != null) {
                try { getContext().unregisterReceiver(receiver); } catch (Exception ignored) {}
                receiver = null;
            }
            receiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent intent) {
                    long got = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                    if (got != id) { return; }
                    Log.i("DIAG", "UPDATE download complete id=" + got);
                    try {
                        Uri uri = dm.getUriForDownloadedFile(id);
                        if (uri == null) {
                            Log.i("DIAG", "UPDATE download uri null");
                            return;
                        }
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(uri, "application/vnd.android.package-archive");
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(i);
                        Log.i("DIAG", "UPDATE installer launched");
                    } catch (Exception e) {
                        Log.i("DIAG", "UPDATE install launch failed " + e.getMessage());
                    }
                }
            };
            IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            if (Build.VERSION.SDK_INT >= 33) {
                getContext().registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                getContext().registerReceiver(receiver, filter);
            }

            JSObject ret = new JSObject();
            ret.put("id", id);
            call.resolve(ret);
        } catch (Exception e) {
            Log.i("DIAG", "UPDATE download error " + e.getMessage());
            call.reject("download failed: " + e.getMessage());
        }
    }
}
