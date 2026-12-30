import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import pkg from './package.json' with { type: 'json' }
import { dropDuplicateOrtWasm } from './vite.drop-duplicate-ort-wasm'
import { reactGrabDev } from './vite.react-grab'
import { workerManualChunks } from './vite.worker-chunks'

/**
 * Dev-only plugin: serve model-packs/tts/ files at /model-packs/tts/ URLs.
 * TTS model .data and package-metadata.json files live in model-packs/tts/wasm-*
 * and need to be accessible to the browser during development.
 */
function serveModelPacks(): Plugin {
  return {
    name: 'serve-model-packs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/model-packs/tts/')) return next()
        const filePath = path.join(process.cwd(), decodeURIComponent(req.url))
        if (!fs.existsSync(filePath)) return next()
        const stat = fs.statSync(filePath)
        if (!stat.isFile()) return next()
        // Manual pipe bypasses server.headers — set isolation headers here too.
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
        res.setHeader('Content-Length', stat.size)
        if (filePath.endsWith('.json')) res.setHeader('Content-Type', 'application/json')
        else res.setHeader('Content-Type', 'application/octet-stream')
        fs.createReadStream(filePath).pipe(res)
      })
    },
  }
}

/**
 * Dev-only plugin: serve onnxruntime-web files from node_modules/onnxruntime-web/dist/.
 *
 * Handles two cases:
 * 1. Explicit wasmPaths requests from workers: /wasm/ort/ort-wasm-simd.wasm
 *    Workers set env.backends.onnx.wasm.wasmPaths = '/wasm/ort/' to load ORT
 *    runtime files. Vite's module transform rejects .mjs dynamic imports from
 *    public/, so this middleware serves them directly.
 *
 * 2. ORT dynamic imports from Vite's pre-bundled .vite/deps/:
 *    When onnxruntime-web is pre-bundled, ORT's runtime does
 *    import('./ort-wasm-simd.mjs') relative to the bundle output. Those sibling
 *    .mjs/.wasm files don't exist in .vite/deps/. This middleware catches them
 *    by filename pattern.
 */
function serveOrtWasm(): Plugin {
  return {
    name: 'serve-ort-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\?.*$/, '') || ''
        let filename: string | null = null

        if (url.startsWith('/wasm/ort/')) {
          // Case 1: explicit wasmPaths from workers
          filename = decodeURIComponent(url.replace('/wasm/ort/', ''))
        } else {
          // Case 2: ORT dynamic imports from .vite/deps/ or other paths
          const match = url.match(/(ort-wasm[^/]*\.(?:mjs|js|wasm))$/)
          if (match) filename = match[1]
        }

        if (!filename) return next()
        const filePath = path.join(process.cwd(), 'node_modules/onnxruntime-web/dist', filename)
        if (!fs.existsSync(filePath)) return next()
        const stat = fs.statSync(filePath)
        if (!stat.isFile()) return next()
        // Manual pipe bypasses server.headers. Under isolation ORT goes
        // multi-threaded and loads its threaded runtime .mjs as nested pthread
        // worker scripts (need COEP); the .wasm needs CORP. Set both here.
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
        res.setHeader('Content-Length', stat.size)
        if (filename.endsWith('.mjs') || filename.endsWith('.js'))
          res.setHeader('Content-Type', 'application/javascript')
        else if (filename.endsWith('.wasm'))
          res.setHeader('Content-Type', 'application/wasm')
        else
          res.setHeader('Content-Type', 'application/octet-stream')
        fs.createReadStream(filePath).pipe(res)
      })
    },
  }
}

/**
 * Dev-only plugin: set cross-origin isolation headers on EVERY response.
 *
 * Electron 40's Chromium requires Cross-Origin-Embedder-Policy for ES module
 * workers even with SharedArrayBuffer from --enable-features. Vite's
 * `server.headers` does not reach all worker-script responses (notably `public/`
 * static workers via sirv, e.g. edge-tts.worker.js, and the `?worker_file`
 * handler for module workers like native-vad.worker.ts), so those load with
 * "COEP-framed resource needs COEP header". A top-of-stack middleware that
 * stamps the headers on every response covers them all. `serve` (dev) only;
 * the packaged app (file://) and the extension build are untouched.
 */
function crossOriginIsolationHeaders(): Plugin {
  return {
    name: 'cross-origin-isolation-headers',
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        next()
      })
    },
  }
}

// https://vitejs.dev/config/
// Main-process externals: runtime dependencies and the sibling files that require() each other.
const mainExternals: Array<string | RegExp> = [
                  'electron',
                  // Everything in `dependencies` ships in the asar's
                  // node_modules and must stay a runtime require. Rollup
                  // externalized these on its own; rolldown bundles them
                  // instead — it inlined fzstd and rewrote tar-stream into
                  // `../node_modules/tar-stream/extract`, reaching past the
                  // package's exports map. Derived from package.json so the
                  // list cannot drift from what actually ships.
                  ...Object.keys(pkg.dependencies ?? {}),
                  // sidecar-bundle reads `sidecarVersion` from the package.json
                  // that forge/electron-builder pack into the asar. Left to
                  // rolldown it gets inlined, baking the whole file — including
                  // the devDependencies list — into the shipped main process.
                  '../package.json',
                  // The main entries `require()` each other (18 sites, and
                  // windows-audio-utils <-> vb-cable-installer is circular).
                  // Rollup left those as runtime requires between the emitted
                  // files; rolldown instead inlines the target entry and leaves
                  // a re-export stub, which mangles CJS exports — a required
                  // sibling came back as the wrong module. Marking siblings
                  // external restores one self-contained file per entry.
                  /^\.\/[a-z0-9-]+$/,
                ];

export default defineConfig(({ command, mode }) => {
  // Load env file based on `mode` in the current working directory
  const env = loadEnv(mode, process.cwd(), '')
  const isServe = command === 'serve'
  const isBuild = command === 'build'
  const sourcemap = isServe || !!process.env.VSCODE_DEBUG
  
  return {
    plugins: [
      isServe && crossOriginIsolationHeaders(),
      isServe && serveModelPacks(),
      isServe && serveOrtWasm(),
      react(),
      // Development builds only: React Grab on each React page, for UI bug reports (task #83).
      reactGrabDev('/src/dev/reactGrab.ts'),
      dropDuplicateOrtWasm(),
      electron({
        main: {
          // Entry points for the main process
          entry: {
            'better-auth-adapter': 'electron/better-auth-adapter.js',
            'browser-user-agent': 'electron/browser-user-agent.js',
            'secret-vault': 'electron/secret-vault.js',
            'session-network-diagnostics': 'electron/session-network-diagnostics.js',
            'caption-share': 'electron/caption-share.js',
            'caption-share-core': 'electron/caption-share-core.js',
            'caption-share-net': 'electron/caption-share-net.js',
            'caption-share-server': 'electron/caption-share-server.js',
            'capture-sources': 'electron/capture-sources.js',
            'distribution-channel': 'electron/distribution-channel.js',
            'macos-audio-utils': 'electron/macos-audio-utils.js',
            'macos-driver-update': 'electron/macos-driver-update.js',
            'main': 'electron/main.js',
            'engine': 'electron/engine/entry.ts',
            'main-window-navigation': 'electron/main-window-navigation.js',
            'engine-host': 'electron/engine-host.js',
            'engine-ipc': 'electron/engine-ipc.js',
            'legacy-sidecar-cleanup': 'electron/legacy-sidecar-cleanup.js',
            'native-dir': 'electron/native-dir.js',
            'sidecar-sku': 'electron/sidecar-sku.js',
            'pulseaudio-utils': 'electron/pulseaudio-utils.js',
            'window-state': 'electron/window-state.js',
            'pipewire-app-audio': 'electron/pipewire-app-audio.js',
            'linux-window-titles': 'electron/linux-window-titles.js',
            'linux-gpu-flags': 'electron/linux-gpu-flags.js',
            'sandbox-recovery': 'electron/sandbox-recovery.js',
            'single-instance': 'electron/single-instance.js',
            'windows-audio-utils': 'electron/windows-audio-utils.js',
            'mic-users-win': 'electron/mic-users-win.js',
            'audio-host': 'electron/audio-host.js',
            'audio-host-path': 'electron/audio-host-path.js',
            'output-form-factor': 'electron/output-form-factor.js',
            'output-form-factor-parse': 'electron/output-form-factor-parse.js',
            'own-app-source': 'electron/own-app-source.js',
            'vb-cable-installer': 'electron/vb-cable-installer.js',
            'squirrel-events': 'electron/squirrel-events.js',
            'squirrel-update': 'electron/squirrel-update.js',
            'topmost-level': 'electron/topmost-level.js',
            'subtitle-window': 'electron/subtitle-window.js',
            'popover-windows': 'electron/popover-windows.js',
            'history-db': 'electron/history-db.js',
            'history-schema': 'electron/history-schema.js',
            'history-store': 'electron/history-store.js',
            'history-ipc': 'electron/history-ipc.js',
            'history-audio': 'electron/history-audio.js',
            'moss-proxy': 'electron/moss-proxy.js',
            'app-schemes': 'electron/app-schemes.js',
            'file-recognition': 'electron/file-recognition.js',
            'text-model-request': 'electron/text-model-request.js',
            'close-handshake': 'electron/close-handshake.js',
            'exit-handler': 'electron/exit-handler.js',
            'update-install-windows': 'electron/update-install-windows.js',
            'update-manager': 'electron/update-manager.js',
            'update-payload': 'electron/update-payload.js',
            'window-caption-dblclick': 'electron/window-caption-dblclick.js',
            'window-caption-menu': 'electron/window-caption-menu.js',
            'ws-header-rules': 'electron/ws-header-rules.js'
          },
          onstart(args) {
            // SOKUJI_DEV_NO_ELECTRON=1 serves the renderer alone, for headless
            // Chromium against `?preview=spine`, without opening a window.
            if (process.env.SOKUJI_DEV_NO_ELECTRON) return
            // Override default [".", "--no-sandbox"] to fix DevTools crash on Linux
            args.startup(["."])
          },
          vite: {
            build: {
              sourcemap,
              minify: isBuild,
              outDir: 'dist-electron',
              // Vite 8 reads `rolldownOptions`; `rollupOptions` is silently
              // ignored here because vite-plugin-electron already normalizes the
              // main config onto the rolldown key. Putting `external` under the
              // old key bundles electron-updater/electron-conf/the native
              // electron-audio-loopback straight into dist-electron.
              rolldownOptions: {
                external: (id: string, importer?: string) => {
                  // The engine is one self-contained bundle: its own ./sibling imports are inlined, unlike the
                  // main-process files, which require() each other at run time.
                  if (importer && /[\\/]electron[\\/]engine[\\/]/.test(importer) && /^\.{1,2}\//.test(id)) return false;
                  return mainExternals.some((m) => (typeof m === 'string' ? m === id : m.test(id)));
                },
                output: {
                  entryFileNames: '[name].js'
                }
              }
            },
            define: {
              'import.meta.env.MODE': JSON.stringify(mode)
            }
          }
        },
        preload: {
          // Entry point for the preload script. It ESM-imports ipc-channels.js,
          // which the single-file preload build inlines into the shipped
          // preload.js (so the invoke allowlist stays an auditable literal in
          // the built artifact).
          input: 'electron/preload.js',
          vite: {
            build: {
              sourcemap: sourcemap ? 'inline' : undefined,
              minify: isBuild,
              outDir: 'dist-electron',
              rolldownOptions: {
                external: ['electron']
              }
            }
          }
        },
        // Polyfill the Electron and Node.js built-in modules for renderer process
        renderer: {}
      })
    ],
    server: {
      port: 5173,
      host: true,
      watch: {
        // Vite recursively watches the whole project tree. Python virtualenvs
        // living under git worktrees (.claude/worktrees/**/.spike/venv — with
        // site-packages holding 100k+ files like onnx/torch) blow past the
        // inotify max_user_watches limit and crash the dev server with ENOSPC.
        // None of these dirs feed the build, so exclude them from the watcher.
        // Merged with Vite's defaults (node_modules, .git already ignored).
        ignored: [
          '**/.claude/worktrees/**',
          '**/.spike/**',
          '**/venv/**',
          '**/.venv/**',
          '**/__pycache__/**',
        ],
      },
      // Cross-origin isolation for the dev server (electron:dev / web dev only).
      // Electron 40's Chromium requires COEP for ES module workers even when SAB
      // comes from --enable-features=SharedArrayBuffer, so without these the
      // ORT/transformers/VAD module workers are blocked at load
      // ("COEP-framed resource needs COEP header"). Dev-server only — the packaged
      // app (file://) and the extension build (separate config) are untouched.
      // (The crossOriginIsolationHeaders plugin covers responses this misses.)
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      },
    },
    build: {
      outDir: 'build',
      assetsDir: 'static',
      sourcemap: true,
      // The LAN caption-share server serves only the viewer's own files, read
      // from this manifest (electron/caption-share-core.js `viewerAssets`). A
      // plain file name, not Vite's default `.vite/manifest.json`: packagers
      // may skip dot-directories.
      manifest: 'asset-manifest.json',
      // Vite 8 reads `rolldownOptions` (see the main-process config above).
      rolldownOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          viewer: fileURLToPath(new URL('./viewer.html', import.meta.url)),
        },
      },
    },
    worker: {
      format: 'es',
      rollupOptions: {
        output: { manualChunks: workerManualChunks },
      },
    },
    base: './',
    define: {
      global: 'globalThis',
      // Define build target for Electron
      'import.meta.env.BUILD_TARGET': JSON.stringify('electron'),
      __APP_VERSION__: JSON.stringify(pkg.version)
    },
    css: {
      preprocessorOptions: {
        scss: {}
      }
    },
    optimizeDeps: {
      exclude: ['electron'],
      include: ['@huggingface/transformers', 'onnxruntime-web'],
    }
  }
})
