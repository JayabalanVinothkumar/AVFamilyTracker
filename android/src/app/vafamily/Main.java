package app.vafamily;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import java.security.MessageDigest;
import java.security.SecureRandom;
import org.json.JSONException;
import org.json.JSONObject;

/** A window for the family's own server. The pages themselves come from there. */
public final class Main extends Activity {
    private static final int FILE = 1, CAMERA = 2, NOTES = 3;

    private Phone phone;
    private WebView web;
    private View start;
    private TextView title, problem;
    private EditText typed;
    private Button go, other;
    private boolean failed;
    private String then = "/"; // what to open after connecting
    private ValueCallback<Uri[]> files;
    private PermissionRequest camera;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        phone = new Phone(this);
        setContentView(R.layout.main);
        web = findViewById(R.id.web);
        start = findViewById(R.id.start);
        title = findViewById(R.id.title);
        problem = findViewById(R.id.problem);
        typed = findViewById(R.id.address);
        go = findViewById(R.id.go);
        other = findViewById(R.id.other);
        typed.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int action, KeyEvent e) {
                if (action == EditorInfo.IME_ACTION_GO) {
                    connect();
                    return true;
                }
                return false;
            }
        });
        setUpWeb();
        phone.askRegularly();
        if (saved != null && phone.address() != null && web.restoreState(saved) != null) {
            showPage();
        } else if (!arrived(getIntent())) {
            open("/");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        arrived(intent);
    }

    @Override
    protected void onStop() {
        super.onStop();
        CookieManager.getInstance().flush();
        // What was just entered here should remind to the minute as well.
        new Thread(new Runnable() {
            @Override
            public void run() {
                phone.ask();
            }
        }).start();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (web.getVisibility() == View.VISIBLE && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    // ---- Where to go ----

    /** Follows a notification, a link or the calendar icon. False if there is nothing special. */
    private boolean arrived(Intent in) {
        Uri link = in.getData();
        if (in.getComponent() != null && in.getComponent().getClassName().endsWith(".Calendar")) {
            open("/calendar");
            return true;
        }
        if ("open".equals(in.getAction()) && in.getStringExtra("open") != null) {
            open(in.getStringExtra("open"));
            return true;
        }
        if (link == null || !"vafamily".equals(link.getScheme())) {
            return false;
        }
        if ("back".equals(link.getHost())) {
            signedInOutside(link);
            return true;
        }
        String url = link.getQueryParameter("url"), address = Net.address(url);
        if (!"open".equals(link.getHost()) || address == null) {
            return false;
        }
        String rest = url.substring(Math.min(url.length(), url.indexOf("://") + 3));
        int slash = rest.indexOf('/');
        rest = slash < 0 ? "/" : rest.substring(slash);
        if (address.equals(phone.address())) {
            open(rest);
        } else {
            // A link can't move the app to another server by itself.
            askAddress(address, rest);
        }
        return true;
    }

    private void open(String path) {
        if (phone.address() == null) {
            askAddress("", path);
            return;
        }
        failed = false;
        web.loadUrl(phone.address() + (path.startsWith("/") ? path : "/"));
        showPage();
    }

    private void showPage() {
        start.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
    }

    private void showStart(int text) {
        title.setText(text);
        problem.setVisibility(View.GONE);
        web.setVisibility(View.GONE);
        start.setVisibility(View.VISIBLE);
        go.setEnabled(true);
    }

    private void askAddress(String known, String path) {
        then = path;
        showStart(R.string.where);
        typed.setVisibility(View.VISIBLE);
        typed.setText(known);
        go.setText(R.string.connect);
        go.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                connect();
            }
        });
        other.setVisibility(phone.address() == null ? View.GONE : View.VISIBLE);
        other.setText(R.string.cancel);
        other.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                open("/");
            }
        });
    }

    private void unreachable() {
        showStart(R.string.unreachable);
        typed.setVisibility(View.GONE);
        go.setText(R.string.again);
        go.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                failed = false;
                web.reload();
                showPage();
            }
        });
        other.setVisibility(View.VISIBLE);
        other.setText(R.string.change);
        other.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                askAddress(phone.address(), "/");
            }
        });
    }

    private void complain(int text) {
        problem.setText(text);
        problem.setVisibility(View.VISIBLE);
        go.setEnabled(true);
        go.setText(R.string.connect);
    }

    private void connect() {
        final String text = typed.getText().toString().trim();
        final String first = Net.address(text);
        if (first == null) {
            complain(text.startsWith("http://") ? R.string.not_safe : R.string.no_address);
            return;
        }
        // At home, a server often has no certificate.
        final String plain = text.contains("://") ? null : Net.address("http://" + text);
        ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(typed.getWindowToken(), 0);
        problem.setVisibility(View.GONE);
        go.setEnabled(false);
        go.setText(R.string.connecting);
        new Thread(new Runnable() {
            @Override
            public void run() {
                final String found = answers(first) ? first : plain != null && answers(plain) ? plain : null;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (isDestroyed()) {
                            return;
                        }
                        if (found == null) {
                            complain(R.string.no_answer);
                            return;
                        }
                        if (!found.equals(phone.address())) {
                            forget();
                            phone.set("address", found);
                            phone.askRegularly();
                        }
                        open(then);
                        web.clearHistory();
                    }
                });
            }
        }).start();
    }

    private static boolean answers(String address) {
        try {
            Net.Answer a = Net.call("GET", address + "/api/hello", null, null);
            return a.code == 200 && new JSONObject(a.text).has("release");
        } catch (Exception e) {
            return false;
        }
    }

    private void forget() {
        phone.forget();
        CookieManager.getInstance().removeAllCookies(null);
        WebStorage.getInstance().deleteAllData();
        web.clearCache(true);
        web.clearHistory();
    }

    // ---- The pages ----

    @SuppressLint("SetJavaScriptEnabled")
    private void setUpWeb() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " VAFamilyApp");
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        // Only pages of the family's server are ever loaded here, see shouldOverrideUrlLoading.
        web.addJavascriptInterface(new Bridge(), "VAPhone");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (!r.isForMainFrame()) {
                    return true;
                }
                if (!Net.ours(phone.address(), u.toString())) {
                    outside(u);
                    return true;
                }
                if ("/api/outside/start".equals(u.getPath())) {
                    signInOutside(u);
                    return true;
                }
                return false;
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap icon) {
                if (!url.startsWith("about:") && !Net.ours(phone.address(), url)) {
                    v.stopLoading();
                    v.loadUrl("about:blank");
                    outside(Uri.parse(url));
                }
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame() && !failed) {
                    failed = true;
                    unreachable();
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> answer, FileChooserParams p) {
                if (files != null) {
                    files.onReceiveValue(null);
                }
                files = answer;
                try {
                    startActivityForResult(p.createIntent(), FILE);
                } catch (ActivityNotFoundException e) {
                    files = null;
                    return false;
                }
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest r) {
                boolean picture = r.getResources().length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r.getResources()[0]);
                if (!picture || !Net.ours(phone.address(), r.getOrigin().toString())) {
                    r.deny();
                } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    r.grant(r.getResources());
                } else {
                    camera = r;
                    requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA);
                }
            }
        });
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String agent, String about, String type, long size) {
                if (!Net.ours(phone.address(), url)) {
                    return;
                }
                String name = URLUtil.guessFileName(url, about, type);
                DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url)).setTitle(name).setMimeType(type)
                        .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url)).setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                if (Build.VERSION.SDK_INT >= 29) {
                    r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                } else {
                    r.setDestinationInExternalFilesDir(Main.this, Environment.DIRECTORY_DOWNLOADS, name);
                }
                ((DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE)).enqueue(r);
            }
        });
    }

    private void outside(Uri u) {
        String s = String.valueOf(u.getScheme());
        if (!s.equals("https") && !s.equals("http") && !s.equals("tel") && !s.equals("sms") && !s.equals("mailto") && !s.equals("webcal") && !s.equals("geo")) {
            return;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            // No app on this phone for it.
        }
    }

    @Override
    protected void onActivityResult(int what, int result, Intent data) {
        super.onActivityResult(what, result, data);
        if (what == FILE && files != null) {
            files.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            files = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int what, String[] names, int[] answers) {
        super.onRequestPermissionsResult(what, names, answers);
        boolean yes = answers.length > 0 && answers[0] == PackageManager.PERMISSION_GRANTED;
        if (what == CAMERA && camera != null) {
            if (yes) {
                camera.grant(camera.getResources());
            } else {
                camera.deny();
            }
            camera = null;
        }
        if (what == NOTES) {
            tellPage();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        tellPage(); // perhaps back from the settings of the phone
    }

    private void tellPage() {
        web.evaluateJavascript("dispatchEvent(new Event('va-phone'))", null);
    }

    // ---- Outside sign-in, in the phone's browser ----

    private void signInOutside(final Uri u) {
        byte[] b = new byte[32];
        new SecureRandom().nextBytes(b);
        final String secret = Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        phone.set("secret", secret);
        final String address = phone.address(), cookies = CookieManager.getInstance().getCookie(address);
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    byte[] sum = MessageDigest.getInstance("SHA-256").digest(secret.getBytes("UTF-8"));
                    final Uri.Builder to = u.buildUpon().appendQueryParameter("phone", Base64.encodeToString(sum, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING));
                    if ("link".equals(u.getQueryParameter("for"))) {
                        to.appendQueryParameter("pass", new JSONObject(Net.call("GET", address + "/api/phone/pass", cookies, null).text).getString("pass"));
                    }
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            outside(to.build());
                        }
                    });
                } catch (Exception e) {
                    openLater("/#/outside/failed");
                }
            }
        }).start();
    }

    private void signedInOutside(Uri link) {
        final String pass = link.getQueryParameter("pass"), secret = phone.get("secret"), address = phone.address();
        String result = link.getQueryParameter("result");
        if (address == null) {
            open("/");
            return;
        }
        if (pass == null || pass.isEmpty() || secret == null) {
            open(result == null || !result.matches("[a-z-]{1,20}") ? "/" : "/#/outside/" + result);
            return;
        }
        phone.set("secret", null);
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    Net.Answer a = Net.call("POST", address + "/api/phone/sign-in", null, new JSONObject().put("pass", pass).put("secret", secret).toString());
                    if (a.code != 200 || a.cookie == null) {
                        openLater("/#/outside/expired");
                        return;
                    }
                    CookieManager.getInstance().setCookie(address, a.cookie);
                    CookieManager.getInstance().flush();
                    openLater("/");
                } catch (Exception e) {
                    openLater("/#/outside/unreachable");
                }
            }
        }).start();
    }

    private void openLater(final String path) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (!isDestroyed()) {
                    // The number makes it a new page, where only a new part after the # would not load it again.
                    open(path.replace("/#", "/?" + System.currentTimeMillis() + "#"));
                }
            }
        });
    }

    // ---- What the pages may ask of the phone ----

    private final class Bridge {
        @JavascriptInterface
        public String info() throws JSONException {
            JSONObject o = new JSONObject();
            o.put("address", phone.address()).put("wants", phone.wants()).put("allowed", phone.allowed());
            if (Build.VERSION.SDK_INT >= 31) {
                int[] tones = {android.R.color.system_accent1_100, android.R.color.system_accent1_200, android.R.color.system_accent1_300, android.R.color.system_accent1_600, android.R.color.system_accent1_700, android.R.color.system_accent1_800, android.R.color.system_accent1_900};
                String[] names = {"100", "200", "300", "600", "700", "800", "900"};
                JSONObject colors = new JSONObject();
                for (int i = 0; i < tones.length; i++) {
                    colors.put(names[i], String.format("#%06x", getColor(tones[i]) & 0xFFFFFF));
                }
                o.put("colors", colors);
            }
            return o.toString();
        }

        @JavascriptInterface
        public void notifications(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    phone.set("notifications", on ? "on" : "off");
                    if (!on) {
                        phone.set("soon", null);
                        phone.set("since", null);
                        phone.setAlarms();
                    }
                    phone.askRegularly();
                    if (on && !phone.allowed()) {
                        if (Build.VERSION.SDK_INT >= 33 && phone.get("asked") == null) {
                            phone.set("asked", "yes");
                            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTES);
                        } else {
                            settings();
                        }
                    }
                    if (on) {
                        new Thread(new Runnable() {
                            @Override
                            public void run() {
                                phone.ask();
                            }
                        }).start();
                    }
                }
            });
        }

        private void settings() {
            startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
        }

        @JavascriptInterface
        public void phoneSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    settings();
                }
            });
        }

        @JavascriptInterface
        public void test(final String title, final String body) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    phone.post("test", title, body, "/", "reminders");
                }
            });
        }

        @JavascriptInterface
        public void change() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    askAddress(phone.address(), "/");
                }
            });
        }

        @JavascriptInterface
        public void forget() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Main.this.forget();
                    web.loadUrl("about:blank");
                    askAddress("", "/");
                }
            });
        }
    }
}
