// Puts our own name in what the API writes itself: e-mails, the invitation
// texts, the wall display page and the name of the shared calendar. Node loads
// this file before the app (NODE_OPTIONS in docker-compose.yml), so the official
// image stays as it is and the name is back after every update.
// Technical names, such as webhook headers, are in other files and do not change.
const fs = require('node:fs');
const path = require('node:path');

const dist = process.env.SERVER_DIST || '/app/server/dist';
const name = process.env.APP_NAME || '';
const files = [
    'lib/mailer.js',
    'lib/displayPage.js',
    'lib/nativeReturn.js',
    'lib/taskAssignment.js',
    'routes/familyInvites.js',
    'routes/calendar.js',
];

if (/^[A-Za-z0-9 ]+$/.test(name)) {
    for (const file of files) {
        // A name is not worth an app that does not start.
        try {
            const full = path.join(dist, file);
            const before = fs.readFileSync(full, 'utf8');
            const after = before
                .replace(/\ban OpenFamily\b/g, `a ${name}`)
                .replace(/\bd(?:\\?'|’)OpenFamily\b/g, `de ${name}`)
                .replace(/(?<![\w/-])OpenFamily(?![\w/])/g, name);
            if (after !== before) fs.writeFileSync(full, after);
        } catch (err) {
            console.error(`family name: ${file} not changed: ${err.message}`);
        }
    }
}
