#!/bin/sh
# Puts our own name in the web pages. nginx's image runs this inside the client
# container at every start, before nginx, so the official image stays as it is
# and the name is back after every update. APP_NAME and APP_SHORT_NAME come
# from docker-compose.yml. Running it twice changes nothing more.
#
# What keeps the name OpenFamily: the card in Settings about the OpenFamily
# project, and addresses such as github.com/NexaFlowFrance/OpenFamily. The
# authors' copyright line moves from the sign-in page to that card. The licence
# (AGPL-3.0) asks to keep such notices, so please move it rather than delete it.
web="${WEB_ROOT:-/usr/share/nginx/html}"

rename() {
    case "$APP_NAME$APP_SHORT_NAME" in
        ''|*[!A-Za-z0-9\ ]*) echo "family name: use letters, digits and spaces only" >&2; return 1 ;;
    esac
    cd "$web" || return 1

    # Phones keep files under /assets/ for good, so changed ones need a new
    # address: /assets/<tag>/. The files stay at the old address too, which
    # means a page works whichever address it asks for.
    tag="n$( { cat "$0"; echo "$APP_NAME"; } | md5sum | cut -c1-8)"
    mkdir -p "assets/$tag" || return 1
    find assets -maxdepth 1 -type f -exec cp {} "assets/$tag/" \; || return 1

    # The texts sit in one line of over 2 MB. Reading it in pieces that end at
    # each "}" keeps this quick and light. The added X protects the file's end.
    for f in "assets/$tag"/*.js sw.js; do
        { cat "$f"; printf X; } | LC_ALL=C awk -v name="$APP_NAME" '
            BEGIN { RS = "}"; ORS = "" }
            NR > 1 { print "}" }
            !/sponsorGithub/ {
                gsub(/\/OpenFamily/, "/\001")
                gsub(/ OpenFamily "/, " \001 \"")
                gsub(/ OpenFamily `/, " \001 `")
                gsub(/ an OpenFamily/, " a " name)
                gsub(/d(\047|’)OpenFamily/, "de " name)
                gsub(/qu(\047|’)OpenFamily/, "que " name)
                gsub(/OpenFamily/, name)
                gsub(/\001/, "OpenFamily")
            }
            /sponsorGithub/ && match($0, /subtitle:"[^"\\]*"/) {
                end = RSTART + RLENGTH - 1
                $0 = substr($0, 1, end - 1) " © OpenFamily, NexaFlow (AGPL-3.0)." substr($0, end)
            }
            # The big title on the sign-in page is in two colours: "Open", "Family".
            /\["Open",/ && /children:"Family"$/ {
                first = name; sub(/ .*/, "", first)
                rest = substr(name, length(first) + 2)
                sub(/\["Open",/, "[\"" first " \",")
                sub(/children:"Family"$/, "children:\"" rest "\"")
            }
            { print }' > /tmp/renamed || return 1
        # Less the X and nothing else.
        head -c "$(($(wc -c < /tmp/renamed) - 1))" /tmp/renamed > "$f" || return 1
    done

    for f in "assets/$tag"/index*.css; do
        printf '\np:has(> a[href="https://nexaflow.fr"]){display:none}\n' >> "$f" || return 1
    done

    sed -i -E "s#assets/(n[0-9a-f]{8}/)?#assets/$tag/#g" sw.js index.html || return 1
    # The page title, and what a chat app shows for a link to the app.
    sed -i -E \
        -e '/(og|twitter):(image|description)|name="description"/d' \
        -e "s#content=\"OpenFamily[^\"]*\"#content=\"$APP_NAME\"#" \
        -e "s#<title>OpenFamily[^<]*</title>#<title>$APP_NAME</title>#" index.html || return 1
    sed -i \
        -e "s#\"name\":\"OpenFamily\"#\"name\":\"$APP_NAME\"#" \
        -e "s#\"short_name\":\"OpenFamily\"#\"short_name\":\"$APP_SHORT_NAME\"#" manifest.webmanifest || return 1
    echo "family name: the pages now say $APP_NAME"
}

# A name is not worth an app that does not start.
rename || echo "family name: not changed everywhere, the app runs anyway" >&2
exit 0
