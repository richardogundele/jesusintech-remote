# JITRemote

The desktop app for [JITRemote](../docs/remotesession.md). It opens `jesusintech.com/remotesession/` in a locked-down window and adds two things the website can't do: it lets the helper control the sharer's mouse and keyboard, with the sharer's permission, and it shows the helper's pointer and drawings on the sharer's real screen. The helper still uses the website, on any computer.

## How control works

1. The sharer opens the app, types their name and generates a code, then gives it to the helper.
2. When the helper connects, the sharer taps one **Allow** button and picks their screen in the share dialog. That tap is the consent; picking **Entire screen** is what lets control and on-screen drawing work (a single window is view-only, and the page offers to share the entire screen instead).
3. Control turns on at once. The app minimises itself and shows a bar: "*Name* is controlling your computer · Stop control". **Ctrl+Alt+Esc** also stops control.
4. A sharer **Stop** is sticky: control cannot come back until the sharer taps **Allow** again. The helper can switch to Pointer or Draw and back to **Take control** within a session the sharer already allowed.
5. The bar stays on screen for as long as a whole screen is shared. When the helper is not in control it reads "*Name* can see your screen" and opens the app.

The main process (`main.js`) owns the grant and every injected input. The page cannot force control on; it can only relay the sharer's Allow tap. Input is dropped unless all of these are true:

- control is granted
- a whole screen is shared
- the click doesn't land on one of the app's own windows
- no key goes to the app while it has focus

The helper can't inject the stop shortcut. Control ends, and held keys and buttons are released, when the sharer stops it, stops sharing, the connection drops, the page reloads or the app closes. Input is validated and rate-limited in `input.js`. `keys.js` maps physical keys, and a Mac helper's Command becomes Control on Windows.

When control cannot start, both people are told why: a single window was shared, the sharer pressed Stop, or (on a Mac) the app has not been allowed under Accessibility. If the operating system refuses input while control is on, for example because an administrator window is in front, the helper is told that too.

## Pointer and drawing

With a whole screen shared, the helper's pointer and strokes are drawn by `overlay.html`, a transparent, click-through, always-on-top window covering the shared screen. It is created when the first mark arrives and closed a few seconds after the screen is clear, so it is never left sitting over the desktop. Marks are validated and rate-limited in the main process, the number kept is capped, and the bar is always raised above them.

In a browser, or when a single window is shared, the marks are drawn over a preview of the share inside the page instead.

## Develop

```bash
npm install --prefix remote-app
npm test --prefix remote-app
node scripts/remote-session-dev.mjs
npm run start:local --prefix remote-app
```

`start:local` points the app at the local server and turns on dry run, which logs input instead of moving the mouse. Without dry run the app really moves your mouse.

`JIT_REMOTE_URL`, `JIT_REMOTE_DRY_RUN` and `JIT_REMOTE_TEST_AUTOANSWER` only work when the app is run from source. An installed app ignores them. To point a build at your own copy of the service, change `officialUrl` in `main.js`.

On a Mac the app also needs **Screen Recording** permission, and **Accessibility** permission for real input. Grant them in System Settings > Privacy & Security, then reopen the app.

`JIT_REMOTE_TEST_AUTOANSWER=1` is for automated checks only. It auto-picks the primary screen in the share dialog (or stands the app's own window in for it where screen recording is not allowed), and it only works together with dry run.

## Build

To build it yourself:

```bash
npm run dist:win --prefix remote-app   # Windows installer; run on Windows
npm run dist:mac --prefix remote-app   # Apple Silicon disk image; run on a Mac
```

The official installers are built from this source by the **Remote app** GitHub Actions workflow in the JesusInTech website repository, whenever `remote-app/` changes on `main`. It runs the tests, checks the input module is inside each package, and starts each packaged app once (`--smoke-test`) before anything is published.

Those builds are published as a release in the public repository `richardogundele/jesusintech-remote`. The files always have the same names, so `jesusintech.com/remote/download` and `/remote/download-mac` always point to the newest ones. Publishing uses the `REMOTE_DOWNLOADS_TOKEN` secret, a fine-grained token that can only write to that repository. Without a working token, the build still runs and the files are only kept as run artifacts. To ship a new version, raise `version` in `package.json`.

## Known limits

- **The apps are not signed.** Windows shows a SmartScreen warning and macOS shows a Gatekeeper warning on first open. Because the Mac app is unsigned, macOS forgets its Accessibility and Screen Recording permission after each update, and the sharer has to remove and re-add it.
- **Windows administrator prompts can't be clicked by the helper.** UAC prompts and windows running as administrator refuse injected input. The sharer handles those themselves.
- **Test on a real Windows PC** after changes to input or the overlay, including a laptop at 125% or 150% display scaling and a second monitor.
- **Session length** is set on the website side with `REMOTE_SESSION_MINUTES` (default two hours). After it, the sharer generates a new code.

See [SECURITY.md](SECURITY.md) for the security model.
