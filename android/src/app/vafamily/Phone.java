package app.vafamily;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.webkit.CookieManager;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the phone remembers, and its notifications. */
final class Phone {
    static final int MOST = 200; // alarms at once; Android allows 500

    private final Context context;
    private final SharedPreferences kept;

    Phone(Context c) {
        context = c.getApplicationContext();
        kept = context.getSharedPreferences("phone", Context.MODE_PRIVATE);
    }

    String get(String name) {
        return kept.getString(name, null);
    }

    void set(String name, String value) {
        kept.edit().putString(name, value).apply();
    }

    String address() {
        return get("address");
    }

    boolean wants() {
        return !"off".equals(get("notifications"));
    }

    boolean allowed() {
        return manager().areNotificationsEnabled();
    }

    private NotificationManager manager() {
        return (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    // ---- Asking the server ----

    /** Asks every quarter of an hour, also after the phone was restarted. */
    void askRegularly() {
        JobScheduler jobs = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (address() == null || !wants()) {
            jobs.cancel(1);
            return;
        }
        if (jobs.getPendingJob(1) == null) {
            jobs.schedule(new JobInfo.Builder(1, new ComponentName(context, Sync.class)).setPeriodic(15 * 60 * 1000L).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build());
        }
    }

    /** Runs on a thread of its own. True if it is worth another try soon. */
    synchronized boolean ask() {
        String address = address();
        if (address == null || !wants()) {
            return false;
        }
        String cookies = CookieManager.getInstance().getCookie(address);
        if (cookies == null || !cookies.contains("va_family=")) {
            signedOut();
            return false;
        }
        try {
            String since = get("since");
            Net.Answer a = Net.call("GET", address + "/api/phone?since=" + (since == null ? "0" : since), cookies, null);
            if (a.code == 401) {
                signedOut();
                return false;
            }
            if (a.code != 200) {
                return a.code >= 500;
            }
            if (!address.equals(address())) {
                return false; // changed while we were asking
            }
            if (a.cookie != null) {
                CookieManager.getInstance().setCookie(address, a.cookie);
                CookieManager.getInstance().flush();
            }
            JSONObject o = new JSONObject(a.text);
            JSONArray news = o.getJSONArray("news");
            // The first time, everything would be old.
            for (int i = 0; since != null && i < news.length(); i++) {
                show(news.getJSONObject(i));
            }
            set("since", String.valueOf(o.getLong("now") - 1));
            set("soon", o.getJSONArray("soon").toString());
            setAlarms();
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    private void signedOut() {
        kept.edit().remove("since").remove("soon").apply();
        setAlarms();
    }

    void forget() {
        signedOut();
        kept.edit().clear().apply();
        askRegularly();
        manager().cancelAll();
    }

    // ---- Reminders ----

    static List<JSONObject> list(String text) {
        List<JSONObject> out = new ArrayList<JSONObject>();
        try {
            JSONArray a = new JSONArray(text == null ? "[]" : text);
            for (int i = 0; i < a.length() && i < MOST; i++) {
                out.add(a.getJSONObject(i));
            }
        } catch (JSONException e) {
            // Nothing readable is the same as nothing.
        }
        return out;
    }

    /** One alarm for each reminder of the next two days. Earlier ones are replaced. */
    void setAlarms() {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        List<JSONObject> soon = list(get("soon"));
        int had = kept.getInt("alarms", 0);
        for (int i = 0; i < Math.max(had, soon.size()); i++) {
            Intent in = new Intent(context, Alarm.class).setAction("show").setData(Uri.parse("vafamily://alarm/" + i));
            if (i >= soon.size()) {
                PendingIntent old = PendingIntent.getBroadcast(context, 0, in, PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
                if (old != null) {
                    alarms.cancel(old);
                    old.cancel();
                }
                continue;
            }
            JSONObject x = soon.get(i);
            PendingIntent p = PendingIntent.getBroadcast(context, 0, in.putExtra("item", x.toString()), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            long at = x.optLong("at");
            if (at < System.currentTimeMillis() - 2 * 3600 * 1000L) {
                alarms.cancel(p);
            } else if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
            } else {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
            }
        }
        kept.edit().putInt("alarms", soon.size()).apply();
    }

    // ---- Notifications ----

    /** Shows something once, however often it arrives: as an alarm and from the server. */
    void show(JSONObject x) {
        String mark = x.optString("mark");
        synchronized (Phone.class) {
            List<String> shown = new ArrayList<String>();
            try {
                JSONArray a = new JSONArray(get("shown") == null ? "[]" : get("shown"));
                for (int i = Math.max(0, a.length() - 300); i < a.length(); i++) {
                    shown.add(a.getString(i));
                }
            } catch (JSONException e) {
                // Start again.
            }
            if (shown.contains(mark)) {
                return;
            }
            shown.add(mark);
            kept.edit().putString("shown", new JSONArray(shown).toString()).commit();
        }
        post(mark, x.optString("title"), x.optString("body"), x.optString("open", "/"), mark.contains("/") ? "reminders" : "news");
    }

    void post(String mark, String title, String body, String open, String channel) {
        NotificationManager m = manager();
        m.createNotificationChannel(new NotificationChannel("reminders", context.getString(R.string.reminders), NotificationManager.IMPORTANCE_HIGH));
        m.createNotificationChannel(new NotificationChannel("news", context.getString(R.string.news), NotificationManager.IMPORTANCE_DEFAULT));
        Intent in = new Intent(context, Main.class).setAction("open").setData(new Uri.Builder().scheme("vafamily").authority("tap").appendPath(mark).build()).putExtra("open", open);
        Notification n = new Notification.Builder(context, channel).setSmallIcon(R.drawable.small).setColor(0xFFC8264F).setContentTitle(title).setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setShowWhen(true)
                .setContentIntent(PendingIntent.getActivity(context, 0, in, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).build();
        m.notify(mark, 1, n);
    }
}
