package app.vafamily;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Talks to the family's server. Has nothing from Android in it, so it is tested on a computer. */
final class Net {
    static final class Answer {
        int code;
        String text = "";
        String cookie; // the new session, if the server gave one
    }

    /**
     * What somebody typed, as the address of a server: "Family.Example.com/" becomes
     * "https://family.example.com". Without encryption only at home, because the session
     * would be readable on the way. Null if it is no address.
     */
    static String address(String typed) {
        String t = typed == null ? "" : typed.trim();
        if (t.isEmpty()) {
            return null;
        }
        if (!t.contains("://")) {
            t = "https://" + t;
        }
        int from = t.indexOf("://") + 3, to = from;
        while (to < t.length() && "/\\?#".indexOf(t.charAt(to)) < 0) {
            to++;
        }
        try {
            URI u = new URI(t.substring(0, to));
            String scheme = u.getScheme().toLowerCase(Locale.ROOT);
            String host = u.getHost();
            if (host == null || u.getUserInfo() != null) {
                return null;
            }
            host = host.toLowerCase(Locale.ROOT);
            if (!(scheme.equals("https") || scheme.equals("http") && atHome(host))) {
                return null;
            }
            boolean usual = u.getPort() < 0 || u.getPort() == (scheme.equals("https") ? 443 : 80);
            return scheme + "://" + host + (usual ? "" : ":" + u.getPort());
        } catch (Exception e) {
            return null;
        }
    }

    static boolean atHome(String host) {
        return host.equals("localhost") || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home.arpa")
                || host.matches("(127|10)\\.\\d+\\.\\d+\\.\\d+") || host.matches("192\\.168\\.\\d+\\.\\d+") || host.matches("172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+");
    }

    /** Whether a page belongs to the server. Only such pages are shown inside the app. */
    static boolean ours(String address, String url) {
        return address != null && url != null && address.equals(address(url));
    }

    static Answer call(String method, String url, String cookies, String body) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod(method);
            c.setInstanceFollowRedirects(false); // the session is for this server only
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setUseCaches(false);
            c.setRequestProperty("X-VA-Family", "1");
            c.setRequestProperty("User-Agent", "VAFamilyApp (Android)");
            if (cookies != null) {
                c.setRequestProperty("Cookie", cookies);
            }
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.getOutputStream().write(body.getBytes("UTF-8"));
            }
            Answer a = new Answer();
            a.code = c.getResponseCode();
            InputStream in = a.code < 400 ? c.getInputStream() : c.getErrorStream();
            if (in != null) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] part = new byte[8192];
                for (int n; (n = in.read(part)) > 0 && out.size() < 2000000; ) {
                    out.write(part, 0, n);
                }
                in.close();
                a.text = out.toString("UTF-8");
            }
            for (Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) {
                if ("Set-Cookie".equalsIgnoreCase(h.getKey())) {
                    for (String v : h.getValue()) {
                        if (v.startsWith("va_family=")) {
                            a.cookie = v;
                        }
                    }
                }
            }
            return a;
        } finally {
            c.disconnect();
        }
    }
}
