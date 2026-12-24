// Single source of truth for renderer → main IPC channels reachable through the
// generic `window.electron.invoke(channel, data)` bridge.
//
// preload.js derives its invoke allowlist from INVOKE_CHANNELS instead of a
// hand-maintained copy, and ipc-channels.test.js guards both directions against
// drift: every allowlist entry must resolve to a real `ipcMain.handle(...)`
// (catching dead placeholders like the old 'invoke-channel'), and every handler
// must be reachable (allowlisted, externally registered, or a dedicated bridge).
//
// Adding an IPC channel the renderer invokes = add its name here. That's it —
// the allowlist and the guard follow automatically.

// Channels whose handlers are registered by a third-party library, not by our
// own `ipcMain.handle` — allowlisted so the renderer can call them, but they
// have no handler in electron/*.js for the guard to find.
export const EXTERNAL_INVOKE_CHANNELS = [
  // electron-audio-loopback registers these in its initMain().
  'enable-loopback-audio',
  'disable-loopback-audio',
];

// Channels that HAVE an `ipcMain.handle` but are intentionally NOT on the
// generic renderer invoke allowlist — the reverse guard exempts them so an
// unallowlisted handler here isn't flagged as accidentally dropped. The Better
// Auth cookieAPI bridge exposes get/getAll/set (which use the allowlisted
// get-cookies/set-cookie); 'clear-cookies' has a handler but no renderer path
// today (no cookieAPI.clear, no invoke('clear-cookies')) — dead until wired,
// and kept off the generic allowlist meanwhile.
export const BRIDGE_ONLY_CHANNELS = [
  'clear-cookies',
];

export const INVOKE_CHANNELS = [
  // Audio system / virtual devices
  'check-audio-system',
  'get-output-devices',
  'open-directory',
  'open-external',
  'create-virtual-speaker',
  'repair-virtual-audio',
  'update-virtual-audio-driver',
  'get-cookies',
  'set-cookie',
  'check-vbcable',
  'install-vbcable',
  'get-distribution-channel',
  'check-sokuji-audio',
  // System audio capture
  'supports-system-audio-capture',
  'list-system-audio-sources',
  'connect-system-audio-source',
  'disconnect-system-audio-source',
  // Per-application capture (Windows): start/stop the capture helper
  'start-app-audio-capture',
  'stop-app-audio-capture',
  // Deep-link into the macOS privacy pane a denied capture needs
  'open-privacy-settings',
  'get-tcc-display-name',
  // Windows: who holds a microphone that would not open, and the settings that fix it
  'list-microphone-users',
  'open-windows-settings',
  // Screen recording permission (macOS)
  'check-screen-recording-permission',
  // Screen context: how the picker gets its choices, and the windows and screens it offers
  'capture-source-mode',
  'list-capture-sources',
  // macOS: ask for Screen Recording again (Sokuji's entry reset, then the prompt), and the restart a new grant needs
  'reask-screen-recording',
  'relaunch-app',
  // Linux: fix PipeWire monitor source volume after loopback capture starts
  'fix-monitor-volume',
  // Opt-in managed session-service transport diagnostics
  'session-network:set-enabled',
  // WebSocket header injection (renderer → main)
  'ws-headers-set',
  'ws-headers-clear',
  // Native local-inference sidecar lifecycle
  'native-host:start',
  'native-host:retry',
  'native-host:stop',
  'native-host:status',
  // Self-contained sidecar bundle install/status
  'sidecar-bundle:status',
  'sidecar-bundle:install',
  'sidecar-bundle:cancel',
  'sidecar-bundle:manifest',
  'sidecar-bundle:remove',
  'sidecar-bundle:usage',
  // Auto-update
  'update-check',
  'update-download',
  'update-install',
  'get-app-version',
  'get-audio-status',
  // Window controls (custom title bar)
  'window:minimize',
  'window:maximize-toggle',
  'window:close',
  // Whether the window is maximized or full screen, for the edge the page draws (electron/window-state.js)
  'window:get-state',
  // Appearance: the renderer's setting, so nativeTheme (menus, dialogs) agrees with the window
  'theme:set',
  // Subtitle mode
  'subtitle:enter',
  'subtitle:exit',
  'subtitle:set-always-on-top',
  'subtitle:set-locked',
  'subtitle:set-fullscreen',
  'subtitle:get-screen-bounds',
  // Popover child-window visibility (see popover-windows.js)
  'popover-window:set-visible',
  // Window-close handshake: the renderer has ended its session.
  'app:close-ready',
  // Window-close handshake: the page asks the user first (notes being written), or the user chose to stay.
  'app:close-asking',
  'app:close-cancelled',
  // Window-close handshake: whether a session is running or tearing down.
  'app:session-busy',
  // LAN caption sharing (electron/caption-share.js)
  'caption-share:start',
  'caption-share:stop',
  'caption-share:patch',
  'caption-share:clear',
  'caption-share:state',
  'caption-share:select-address',
  'caption-share:set-wifi',
  'caption-share:present',
  // History (electron/history-ipc.js)
  'history:status',
  'history:open-record',
  'history:close-record',
  'history:get-record',
  'history:list-records',
  'history:rename-record',
  'history:put-leg',
  'history:put-segments',
  'history:drop-segments',
  'history:put-notices',
  'history:get-legs',
  'history:create-transcript',
  'history:delete-transcript',
  'history:append-sentences',
  'history:revise-sentences',
  'history:drop-sentences',
  'history:edit-sentences',
  'history:apply-correction',
  'history:revert-correction',
  'history:list-corrections',
  'history:restore-sentence',
  'history:get-sentences',
  'history:rename-speaker',
  'history:reassign-sentence',
  'history:reassign-sentences',
  'history:edit-notes',
  'history:get-speakers',
  'history:save-notes',
  'history:list-notes',
  'history:get-notes',
  'history:update-notes-names',
  'history:search',
  'history:bin-records',
  'history:restore-records',
  'history:purge-records',
  'history:drop-track',
  'history:usage',
  'history:append-track',
  'history:save-track',
  'history:recognize',
  'history:recognize-cancel',
  'history:recognize-status',
  // A compatible text-model service, asked from the main process (electron/text-model-request.js)
  'text-model:request',
  'text-model:cancel',
  // The user's API keys, encrypted by the system (electron/secret-vault.js)
  'secrets-read',
  'secrets-write',
  // Externally-registered (electron-audio-loopback)
  ...EXTERNAL_INVOKE_CHANNELS,
];
