# JITRemote

Open-source remote help that you host yourself. One person shares their screen with a one-time code; someone they trust joins from any browser to see it, talk, point, draw and, with the desktop app, control the mouse and keyboard.

This repository is the code. To use JITRemote, deploy your own copy: it runs on your own Netlify site and, if you want a relay, your own Cloudflare account. The steps are under [Host your own](#host-your-own).

## How it works

1. The sharer types their name, accepts the terms and generates a 12-digit code. It works once and expires after five minutes.
2. The helper opens the page, enters their name and the code.
3. The sharer sees the helper's name, taps **Allow** and picks their screen. That tap is the consent.
4. Screen, voice, pointer, drawings and input travel directly between the two computers over WebRTC. The server only introduces them and records nothing.

The sharer can stop control at any moment with the **Stop control** bar or **Ctrl+Alt+Esc**, and only they can turn it back on.

The person being helped needs the desktop app only if the helper should control their computer or draw on their real screen. The helper always uses the web page.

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

1. **Deploy the service.** Fork this repository and deploy it to Netlify. `netlify.toml` serves `public/` and the functions, which keep session records in Netlify Blobs.
2. **Add a relay (optional).** Without one, two computers that cannot reach each other directly will fail to connect. Set `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_API_TOKEN` from your own Cloudflare Realtime TURN key, or put any other TURN service in `REMOTE_SESSION_ICE_SERVERS`. Relayed traffic is billed to your account, so decide who may use your copy. Details are in [docs/remotesession.md](docs/remotesession.md).
3. **Make the page yours.** Replace the terms of use, contact address, branding and download links in `public/remotesession/index.html`, and the download redirects in `netlify.toml`.
4. **Build your app.** Change `officialUrl` in `remote-app/main.js` to your address, give the app your own `appId` and name in `remote-app/package.json`, then run `npm run dist:win` or `npm run dist:mac` in `remote-app/`. The **Release the desktop app** workflow does the same in GitHub Actions and publishes the installers as a release of your fork.

The app only ever talks to the one address it was built for. The installers under Releases are built for JesusInTech's own copy and will not connect to yours.

## Security

Read [remote-app/SECURITY.md](remote-app/SECURITY.md) for what protects the person sharing and what the design does not protect against. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Code signing policy

JITRemote is applying for free code signing from the SignPath Foundation. Until that is approved, the installers under Releases are not signed. Once it is, the Windows installer will carry this credit:

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- Only the Windows installer built by the **Release the desktop app** workflow in this repository, from the source on `main`, is signed. Nothing built anywhere else is.
- Committers and reviewers: [Richard Ogundele](https://github.com/richardogundele). Every change from anyone else arrives as a pull request and is reviewed before it is merged.
- Approvers: [Richard Ogundele](https://github.com/richardogundele). Each release is approved by hand before it is signed.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

During a session that the sharer starts and allows, screen, voice, pointer, drawings and input go directly to the helper's computer. If the two computers cannot reach each other directly and the host has set up a relay, that traffic passes through the relay (Cloudflare Realtime TURN on JesusInTech's copy; see [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/)). The server only introduces the two sides and records nothing.

## Uninstalling

- **Windows:** Settings > Apps > Installed apps > JITRemote > Uninstall.
- **Mac:** drag JITRemote from Applications to the Bin.

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT. See [LICENSE](LICENSE).
