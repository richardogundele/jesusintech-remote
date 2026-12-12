# Contributing to JITRemote

Thank you for helping. JITRemote lets one person control another person's computer, so changes are judged first on whether the person sharing stays in charge.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Report security problems privately. See [SECURITY.md](SECURITY.md).

## Set up

```bash
npm install
npm run dev                               # the page and the server at http://127.0.0.1:8899/remote
npm install --prefix remote-app
npm run start:local --prefix remote-app   # the desktop app, in dry run
npm test
```

## What a change needs

- **Tests pass**, and new behaviour in `remote-app/input.js` or `netlify/functions/remote-session.mjs` comes with a test.
- **Old apps keep working.** The page is served to every installed version of the app. Check for a feature before using it (for example `remoteApp?.annotate`) and accept the replies older versions send.
- **Consent stays with the sharer.** Nothing may turn control on without the sharer's tap, weaken Stop, hide the bar, or let the page do what only the app's main process should decide.
- **No new permissions, network destinations or dependencies** without saying why in the pull request.
- **Tested for real** when you touch input or the overlay: on Windows if you can, including a display scaled to 125% or 150%. Say in the pull request what you tested and what you could not.

## How changes land

This repository mirrors the JITRemote folders of the JesusInTech website repository, which is where the live page is deployed from. A maintainer applies accepted pull requests there and they come back here with the next sync, so your commit may be re-created rather than merged as it is. You keep the credit.
