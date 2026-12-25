package app.vafamily;

/** Which addresses the app accepts. Runs on a computer, see tools/android.sh. */
public final class NetTest {
    private static void same(String typed, String want) {
        String got = Net.address(typed);
        if (want == null ? got != null : !want.equals(got)) {
            throw new AssertionError(typed + " became " + got + " instead of " + want);
        }
    }

    public static void main(String[] args) {
        same(" Family.Example.com/ ", "https://family.example.com");
        same("https://family.example.com:443/invite/#abc|x y", "https://family.example.com");
        same("https://family.example.com:8443", "https://family.example.com:8443");
        same("http://family.example.com", null);
        same("http://192.168.1.5:3090/#/tasks", "http://192.168.1.5:3090");
        same("http://172.20.0.1", "http://172.20.0.1");
        same("http://172.40.0.1", null);
        same("http://192.168.1.5.example.com", null);
        same("https://family.example.com@evil.example/", null);
        same("https://evil.example\\@family.example.com/", "https://evil.example");
        same("javascript://family.example.com/%0aalert(1)", null);
        same("", null);
        same("two words", null);
        if (Net.ours("https://a.example", "https://a.example.evil.example/") || Net.ours("https://a.example", "http://a.example/") || !Net.ours("https://a.example", "https://a.example/#/x")) {
            throw new AssertionError("ours");
        }
        System.out.println("addresses ok");
    }
}
