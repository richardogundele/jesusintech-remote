# JITRemote security model

JITRemote lets one person see and, in the desktop app, control another person's computer. This page says what protects the person sharing, what the design does not protect against, and how to report a problem.

## What has to be true before anyone can control a computer

1. The sharer generates a 12-digit code. It works once and expires after five minutes. The server stores only a hash of it.
2. Someone enters that code with their name. The sharer sees the name.
3. The sharer taps **Allow** and picks **Entire screen** in the app's own picker. The picker belongs to the app, not the page, so a page cannot answer it.
4. Only then does the app accept input, and only while every one of these holds: control is on, the shared screen still exists, the click is not on one of the app's own windows, and the app's window does not have keyboard focus.

The sharer can end control at any moment with the **Stop control** bar or **Ctrl+Alt+Esc**. The helper cannot press that shortcut or click the bar, and a Stop holds until the sharer taps Allow again. Control also ends when sharing stops, the connection drops, the page reloads or the app closes, and any held key or button is released.

## How the pieces are locked down

**The app**

- It opens one address and trusts one origin. Every call from the page is checked to come from that origin, in the main frame of the main window.
- The address, dry run and the test picker can only be changed when running from source. An installed app ignores the environment.
- An installed app refuses to start with a debugging port, and is built with the Electron switches that would let another program run code as the app turned off (`runAsNode`, `NODE_OPTIONS`, `--inspect`, loading code from outside the package).
- Every window is sandboxed with context isolation. No window can open a pop-up, embed another page or navigate away; only the main window navigates, and only within the trusted site. Downloads are refused.
- The page may ask for screen capture and the microphone. The camera and everything else are refused.
- Input is validated field by field, limited to 300 events a second, and never interpreted as a command: a message is a mouse position, a button, a wheel step or a physical key.
- Pointer and drawing marks are validated, limited to 400 a second and capped in number. They are drawn in a click-through window in one fixed colour, and the bar is kept above them.

**The server** (`netlify/functions/remote-session.mjs`)

- It only passes connection details between the two people. Screen, voice, input and drawings travel directly between them, encrypted by WebRTC, through an encrypted relay only when a direct path is blocked. Nothing is recorded.
- Each side holds its own secret; the server stores hashes and compares them in constant time. Relay credentials are short-lived and issued only after both people have joined.
- Requests are size-capped and rate-limited per address. Names are stripped of control and direction characters. Only the two fields a connection needs are stored from what a client sends.
- Session records are deleted about a day after they end.

**The page** is served with a content security policy that allows scripts, styles and connections from its own origin only, and it writes names to the page as text, never as HTML.

## What this does not protect against

- **Someone the sharer chose to trust.** A helper who has been allowed in can do anything the sharer could do with the mouse and keyboard. The warnings on the page are the defence against phone scams, and they depend on the sharer reading them.
- **A compromised website.** The app trusts the page at its one address. Anyone who could change that page could ask a sharer to share their screen under a false name. They would still need the sharer to pick a screen in the app's picker.
- **A computer that is already compromised.** A program running as the sharer can already see the screen and type.
- **Unsigned builds.** The Windows and Mac apps are not code-signed yet, so the operating system cannot confirm who built them. Download them only from the official page.
- **Third-party code.** The input library pulls in an image library the app never uses. `npm audit` still reports moderate advisories against it that have no fix yet.

## Reporting a problem

Email contact@richardogundele.com with what you found and how to reproduce it. Please do not open a public issue for a security problem.
