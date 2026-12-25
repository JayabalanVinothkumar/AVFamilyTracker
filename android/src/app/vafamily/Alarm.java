package app.vafamily;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONException;
import org.json.JSONObject;

/** The moment of a reminder. After a restart of the phone it sets the alarms again. */
public final class Alarm extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Phone phone = new Phone(context);
        if (!"show".equals(intent.getAction())) {
            phone.askRegularly();
            phone.setAlarms();
            return;
        }
        try {
            if (phone.wants()) {
                phone.show(new JSONObject(String.valueOf(intent.getStringExtra("item"))));
            }
        } catch (JSONException e) {
            // Not from us.
        }
    }
}
