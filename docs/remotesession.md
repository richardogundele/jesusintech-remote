# JITRemote

Free public attended remote desktop app by JesusInTech, served at `https://remote.jesusintech.com/remote` (and `/remotesession/` for the installed Electron app). Installed apps up to 1.1.0 open `https://jesusintech.com/remotesession/`, which passes through to the same service:

1. The person sharing their screen types their name, agrees to the terms of use, clicks **Generate 12-digit code**, and shares the one-time code. The code works once and expires after five minutes.
2. Anyone helping opens `https://remote.jesusintech.com/remote` in any browser, enters their name and the 12-digit code under **Connect to a screen**, and clicks **Connect to screen**. No account or access key is required.
3. Once connected, the sharer sees the helper's name, taps **Allow**, and picks their screen. That single tap is the consent.
4. The helper can view, talk over the built-in two-way WebRTC voice call, point, draw, and — when the sharer uses the free desktop app — control the sharer's mouse and keyboard. Either side can end the session; sessions also expire automatically after `REMOTE_SESSION_MINUTES` (default two hours).

## Terms of use

Before generating a code, the sharer must tick to accept the terms of use shown on the page. The server refuses any code request without the current `termsVersion` and stores the accepted version and timestamp with the session.

To change the terms, edit them in `public/remotesession/index.html` and update the version in three places: `termsVersion` in `netlify/functions/remote-session.mjs`, `TERMS_VERSION` in `public/remotesession/app.js`, and the "Last updated" date in `index.html`. `tests/remote-session.test.mjs` enforces that all three stay in sync.

## Remote control

In a browser the helper can view, talk, point, and draw. For full mouse and keyboard control, the person being helped runs the free **JITRemote** desktop app (Windows 10/11 or macOS Apple Silicon). While a whole screen is shared, a floating bar shows who can see or control it, and pressing **Stop control** (or **Ctrl+Alt+Esc**) revokes control immediately until the sharer taps **Allow** again. See [remote-app/README.md](../remote-app/README.md) and the security model in [remote-app/SECURITY.md](../remote-app/SECURITY.md).

## Pointer and drawing

The helper's pointer and strokes travel over the same direct connection as the screen. In the desktop app, with a whole screen shared, they are drawn on the sharer's screen itself by a click-through overlay. In a browser, or when a single window is shared, they are drawn over a preview of the share inside the page.

## Why control may be unavailable

The helper's page says which of these applies:

- The sharer is using a browser instead of the desktop app. Browsers cannot move a mouse or type.
- The sharer picked a single window. The page offers them a button to share the entire screen instead.
- The sharer pressed Stop. Only they can turn control back on, with Allow.
- On a Mac, JITRemote is not allowed under System Settings > Privacy & Security > Accessibility.
- The computer refused the input, for example because an administrator window is in front.

## Set up

Optional Netlify environment variables for Functions:

- **Relay.** `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_API_TOKEN` from a Cloudflare Realtime TURN key. Short-lived relay credentials are issued only after both participants have joined. Alternatively, `REMOTE_SESSION_ICE_SERVERS` can hold a JSON `iceServers` list. With neither set, WebRTC uses STUN only.
- **Session length (optional).** `REMOTE_SESSION_MINUTES` sets how long a session lasts (5–240 minutes, default 120).

## Local verification

- `npm test` — everything below.
- `node --test tests/remote-session.test.mjs` — signalling, public code+name join, single-use races, terms sync, and session expiry.
- `npm test --prefix remote-app` — desktop input validation, screen coordinate mapping, key mapping, protected windows, and rate limiting.
- `npm run dev` — the page and the function at `http://127.0.0.1:8899/remote`, with an in-memory store.
