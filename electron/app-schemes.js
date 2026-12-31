// electron/app-schemes.js
//
// The app's own URL schemes. Electron takes the privileged ones in one call, made before the app is ready: a second
// call would replace the first.
'use strict';

const { HISTORY_SCHEME, HISTORY_PRIVILEGES } = require('./history-audio.js');
const { MOSS_SCHEME, MOSS_PRIVILEGES } = require('./moss-proxy.js');

function registerAppSchemes(protocol) {
  protocol.registerSchemesAsPrivileged([
    { scheme: HISTORY_SCHEME, privileges: HISTORY_PRIVILEGES },
    { scheme: MOSS_SCHEME, privileges: MOSS_PRIVILEGES },
  ]);
}

module.exports = { registerAppSchemes };
