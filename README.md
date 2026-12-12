# JITRemote

Free, open-source remote help by [JesusInTech](https://jesusintech.com). One person shares their screen with a one-time code; someone they trust joins from any browser to see it, talk, point, draw and, with the desktop app, control the mouse and keyboard.

Use it at **[jesusintech.com/remote](https://jesusintech.com/remote)**. No account, no payment.

## Download the desktop app

The person being helped needs the app only if the helper should control their computer or draw on their real screen. The helper always uses the website.

- [Windows 10/11](https://github.com/richardogundele/jesusintech-remote/releases/latest/download/JITRemote-Setup.exe)
- [macOS, Apple Silicon](https://github.com/richardogundele/jesusintech-remote/releases/latest/download/JITRemote.dmg)

The installers are not code-signed yet, so Windows and macOS show a warning the first time you open them.

## How it works

1. The sharer types their name, accepts the terms and generates a 12-digit code. It works once and expires after five minutes.
2. The helper opens the page, enters their name and the code.
3. The sharer sees the helper's name, taps **Allow** and picks their screen. That tap is the consent.
4. Screen, voice, pointer, drawings and input travel directly between the two computers over WebRTC. The server only introduces them and records nothing.

The sharer can stop control at any moment with the **Stop control** bar or **Ctrl+Alt+Esc**, and only they can turn it back on.

## What is in this repository

| Folder | What it is |
| --- | --- |
| `remote-app/` | The Electron desktop app: a locked-down window on the page, plus input control and the on-screen drawing overlay. See [remote-app/README.md](remote-app/README.md). |
| `public/remotesession/` | The web page both people use. Plain HTML, CSS and JavaScript, no build step. |
| `netlify/functions/` | The signalling function that introduces the two sides, and a daily clean-up of expired sessions. |
| `scripts/remote-session-dev.mjs` | A local server for the page and the function, with an in-memory store. |
| `tests/`, `remote-app/test/` | Tests for the server and for the app's input handling. |
| `docs/remotesession.md` | How the service behaves and how it is configured. |

## Run it locally

You need Node 22 or newer.

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:8899/remote` in two browser windows, generate a code in one and join from the other.

To try the desktop app against the local server:

```bash
npm install --prefix remote-app
npm run start:local --prefix remote-app
```

`start:local` turns on dry run, which logs the helper's input instead of moving your mouse.

## Tests

```bash
npm test
```

## Host your own

1. Deploy this repository to Netlify. `netlify.toml` serves `public/` and the functions, which keep session records in Netlify Blobs.
2. Optionally set a relay so connections work across strict networks: `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_API_TOKEN`, or `REMOTE_SESSION_ICE_SERVERS`. Details are in [docs/remotesession.md](docs/remotesession.md).
3. Point the app at your address by changing `officialUrl` in `remote-app/main.js`, give it your own `appId` and name in `remote-app/package.json`, and build it with `npm run dist:win` or `npm run dist:mac` in `remote-app/`.
4. Replace the terms of use, contact address and download links in `public/remotesession/index.html` with your own.

## Security

Read [remote-app/SECURITY.md](remote-app/SECURITY.md) for what protects the person sharing and what the design does not protect against. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT. See [LICENSE](LICENSE).
