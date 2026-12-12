// JITRemote: a locked-down window onto the JITRemote page that can also let a helper control the sharer's
// computer and show the helper's pointer and drawings on the sharer's screen. The page does the session work;
// this process owns the screen picker, the control grant, every injected input and everything drawn on screen,
// so nothing the page or the helper sends can skip the sharer's consent.
const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, screen, session, shell, systemPreferences } = require('electron');
const path = require('node:path');
const { createInjector, createLimiter, inside, toDip, validateMark } = require('./input');

// The page this app trusts. To run your own copy of the service, change this address and build the app.
const officialUrl = 'https://remote.jesusintech.com/remotesession/';
// Overrides are for development only. An installed app always opens the official page, always uses the real
// screen picker and always sends real input, whatever its environment says.
const development = !app.isPackaged;
const startUrl = (development && process.env.JIT_REMOTE_URL) || officialUrl;
const allowedOrigin = new URL(startUrl).origin;
const dryRun = development && process.env.JIT_REMOTE_DRY_RUN === '1';
// For automated checks only: answers the picker. It works only in dry run, which never touches the real mouse
// or keyboard.
const autoAnswer = dryRun && process.env.JIT_REMOTE_TEST_AUTOANSWER === '1';
// Used by the build to check that a packaged app starts and loads its input module.
const smokeTest = process.argv.includes('--smoke-test');
const stopShortcut = 'Control+Alt+Escape';

// A debugging port would let any program on the computer drive this app, and with it the mouse and keyboard.
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'].some(name => app.commandLine.hasSwitch(name))) app.exit(1);
app.enableSandbox();

let mainWindow = null, pickerWindow = null, barWindow = null, overlayWindow = null;
let sharedDisplayId = null;
let control = { granted: false, shortcut: false };
let guide = { name: '', platform: 'other' };
// Consent lives in the sharer tapping "Allow" on the page. This only becomes true when the sharer presses Stop
// or the hotkey, and while it is true control cannot come back until the sharer taps Allow again.
let memberStopped = false;
// Lets the page hold input back while it asks the sharer something.
let pageBlocked = false;
let permissionPromptOpen = false, lastInputProblem = 0;
let overlayReady = false, overlayQueue = [], overlayIdleTimer = null, strokesShown = false;

if (!app.requestSingleInstanceLock()) app.quit();

const alive = window => Boolean(window) && !window.isDestroyed();
// Windows the helper must never click or type into. The overlay is left out: it covers the whole screen but
// lets every click through.
const protectedWindows = () => [mainWindow, pickerWindow, barWindow].filter(alive);
const sameOrigin = value => { try { return new URL(value).origin === allowedOrigin; } catch { return false; } };
function sharedDisplay() { return sharedDisplayId == null ? null : screen.getAllDisplays().find(display => String(display.id) === sharedDisplayId) || null; }
function fromPage(event) {
  const frame = event.senderFrame;
  return Boolean(alive(mainWindow) && event.sender === mainWindow.webContents && frame && frame === mainWindow.webContents.mainFrame && sameOrigin(frame.url));
}
function sendToPage(channel, payload) { if (alive(mainWindow)) mainWindow.webContents.send(channel, payload); }

function backend() {
  if (dryRun) {
    const log = (...args) => console.log('[dry run]', ...args);
    return { move: (x, y) => log('move', x, y), press: b => log('press', b), release: b => log('release', b), scroll: (x, y) => log('scroll', x, y), keyDown: k => log('keyDown', k), keyUp: k => log('keyUp', k) };
  }
  const { mouse, keyboard, Button, Key, Point } = require('@nut-tree-fork/nut-js');
  mouse.config.autoDelayMs = 0;
  keyboard.config.autoDelayMs = 0;
  const buttons = [Button.LEFT, Button.MIDDLE, Button.RIGHT];
  // Windows wheel events count in 120ths of a notch; macOS scrolls in pixels.
  const unit = process.platform === 'win32' ? 120 : 100;
  return {
    move: (x, y) => mouse.setPosition(new Point(x, y)),
    press: button => mouse.pressButton(buttons[button]),
    release: button => mouse.releaseButton(buttons[button]),
    async scroll(ticksX, ticksY) {
      if (ticksY > 0) await mouse.scrollDown(ticksY * unit); else if (ticksY < 0) await mouse.scrollUp(-ticksY * unit);
      if (ticksX > 0) await mouse.scrollRight(ticksX * unit); else if (ticksX < 0) await mouse.scrollLeft(-ticksX * unit);
    },
    keyDown: key => keyboard.pressKey(Key[key]),
    keyUp: key => keyboard.releaseKey(Key[key]),
  };
}

const injector = createInjector(backend(), {
  context() {
    const display = sharedDisplay();
    return {
      // Input stops while the page is asking the sharer something, so the helper can never answer for them.
      allowed: control.granted && !pageBlocked && Boolean(display),
      keyboardBlocked: protectedWindows().some(window => window.isFocused()),
      swapMeta: guide.platform === 'mac' && process.platform !== 'darwin',
      toScreen(x, y) {
        const dip = toDip(x, y, display.bounds);
        return { dip, screen: process.platform === 'win32' ? screen.dipToScreenPoint(dip) : dip };
      },
      // Clicks never land on this app's own windows, including the bar.
      isProtected: point => protectedWindows().some(window => window.isVisible() && !window.isMinimized() && inside(point, window.getBounds())),
    };
  },
  // The operating system refused some input (an administrator window, a missing permission). Say so, at most
  // every ten seconds, so the helper is not left clicking at nothing.
  onError(error) {
    console.error('Input failed', error);
    const at = Date.now();
    if (at - lastInputProblem < 10_000) return;
    lastInputProblem = at;
    sendToPage('remote:input-problem', { reason: 'input-failed' });
  },
});

// ---- The bar: on screen for as long as a whole screen is shared ----
function closeBar() { const window = barWindow; barWindow = null; if (alive(window)) window.destroy(); }
function barState() { return { mode: control.granted ? 'control' : 'view', name: guide.name, shortcut: Boolean(control.shortcut) }; }
function syncBar() {
  const display = sharedDisplay();
  if (!display || !guide.name) { closeBar(); return; }
  if (alive(barWindow)) { barWindow.webContents.send('bar:state', barState()); return; }
  const width = 520, height = 64;
  const { x, y, width: areaWidth, height: areaHeight } = display.workArea;
  const window = new BrowserWindow({
    width, height, x: Math.round(x + (areaWidth - width) / 2), y: y + areaHeight - height - 16,
    // Not focusable: if the bar took focus, the helper's typing would be blocked as input aimed at this app.
    frame: false, resizable: false, movable: true, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, focusable: false,
    webPreferences: { preload: path.join(__dirname, 'bar-preload.js'), contextIsolation: true, sandbox: true },
  });
  barWindow = window;
  window.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  window.webContents.on('did-finish-load', () => {
    if (barWindow !== window) return;
    window.webContents.send('bar:state', barState());
    window.showInactive();
    window.moveTop();
  });
  window.on('closed', () => { if (barWindow === window) barWindow = null; });
  window.loadFile(path.join(__dirname, 'bar.html'));
}

// ---- The overlay: the helper's pointer and drawings, on the shared screen itself ----
// It only exists while there is something to show, so it never sits over the desktop for nothing.
function closeOverlay() {
  clearTimeout(overlayIdleTimer);
  const window = overlayWindow;
  overlayWindow = null; overlayReady = false; overlayQueue = []; strokesShown = false;
  if (alive(window)) window.destroy();
}
function overlayBounds(display) {
  const { x, y, width, height } = display.bounds;
  // One pixel short of the full height: Windows treats a window that exactly covers a screen as a full-screen
  // app and hides the taskbar behind it.
  return { x, y, width, height: process.platform === 'win32' ? height - 1 : height };
}
function ensureOverlay() {
  if (alive(overlayWindow)) return overlayWindow;
  const display = sharedDisplay();
  if (!display) return null;
  const bounds = overlayBounds(display);
  const window = new BrowserWindow({
    ...bounds, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true, show: false, enableLargerThanScreen: true, roundedCorners: false,
    webPreferences: { preload: path.join(__dirname, 'overlay-preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  overlayWindow = window; overlayReady = false; overlayQueue = [];
  // Every click and key goes straight through to whatever is underneath.
  window.setIgnoreMouseEvents(true);
  window.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  window.webContents.once('did-finish-load', () => {
    if (overlayWindow !== window) return;
    overlayReady = true;
    for (const [channel, payload] of overlayQueue) window.webContents.send(channel, payload);
    overlayQueue = [];
    // Set again once it exists: a window created on one screen can be resized when it lands on another.
    window.setBounds(bounds);
    window.showInactive();
    // The bar must stay reachable above anything a helper draws.
    if (alive(barWindow)) barWindow.moveTop();
  });
  window.on('closed', () => { if (overlayWindow === window) { overlayWindow = null; overlayReady = false; } });
  window.loadFile(path.join(__dirname, 'overlay.html'));
  return window;
}
function toOverlay(channel, payload) {
  const window = ensureOverlay();
  if (!window) return;
  if (overlayReady) window.webContents.send(channel, payload);
  else if (overlayQueue.length < 2000) overlayQueue.push([channel, payload]);
}
function restOverlay() {
  clearTimeout(overlayIdleTimer);
  if (!strokesShown) overlayIdleTimer = setTimeout(() => { if (!strokesShown) closeOverlay(); }, 8000);
}
function showMark(mark) {
  if (dryRun) console.log('[dry run] mark', mark.event, mark.x.toFixed(3), mark.y.toFixed(3));
  if (mark.event === 'start') strokesShown = true;
  toOverlay('overlay:mark', mark);
  restOverlay();
}
function clearMarks() {
  if (dryRun) console.log('[dry run] clear marks');
  strokesShown = false;
  if (alive(overlayWindow)) { toOverlay('overlay:clear'); restOverlay(); }
}

// Sharing stopped: nothing of the session stays on screen.
function endShare() {
  sharedDisplayId = null;
  guide = { name: '', platform: guide.platform };
  closeOverlay();
  closeBar();
}

function revoke(reason) {
  // A sharer Stop (bar button or hotkey) holds until the sharer taps Allow again.
  if (reason === 'member-stopped') memberStopped = true;
  if (!control.granted) return;
  control = { granted: false, shortcut: false };
  injector.releaseAll();
  globalShortcut.unregister(stopShortcut);
  // When the helper only lets go to point and draw, the app stays out of the way so they can do it on the
  // sharer's screen. Anything else brings the app back so the sharer can see what happened.
  if (reason !== 'guide-released' && alive(mainWindow) && mainWindow.isMinimized()) mainWindow.restore();
  syncBar();
  sendToPage('remote:control-changed', { granted: false, reason });
}

// On a Mac, clicks and keystrokes only reach the system once the sharer allows this app under Accessibility.
function inputPermitted() { return process.platform !== 'darwin' || dryRun || systemPreferences.isTrustedAccessibilityClient(false); }
async function explainInputPermission() {
  if (permissionPromptOpen) return;
  permissionPromptOpen = true;
  try {
    systemPreferences.isTrustedAccessibilityClient(true); // shows the system Accessibility prompt
    if (alive(mainWindow) && mainWindow.isMinimized()) mainWindow.restore();
    const options = {
      type: 'warning', buttons: ['Open Settings', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
      title: 'JITRemote',
      message: 'Allow remote control on this Mac',
      detail: 'Turn on JITRemote under System Settings > Privacy & Security > Accessibility, then tap Allow again. If JITRemote is already switched on there, remove it with the minus button, add it again and reopen JITRemote (this is needed after an update).',
    };
    const { response } = alive(mainWindow) ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
    if (response === 0) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  } finally { permissionPromptOpen = false; }
}

// Turns control on and answers { granted, reason }. It needs a shared whole screen, never overrides a sharer
// Stop, and on a Mac needs the Accessibility permission. Consent is the sharer tapping Allow on the page and
// choosing their screen in the picker; this process records it and shows the bar.
function grantControl() {
  if (!sharedDisplay()) return { granted: false, reason: 'no-screen' };
  if (memberStopped) return { granted: false, reason: 'member-stopped' };
  if (!inputPermitted()) { syncBar(); explainInputPermission(); return { granted: false, reason: 'needs-accessibility' }; }
  if (!control.granted) {
    const shortcut = globalShortcut.register(stopShortcut, () => revoke('member-stopped'));
    if (!shortcut) console.warn(`Could not register ${stopShortcut}; the Stop control bar is the only way to stop.`);
    control = { granted: true, shortcut };
  }
  syncBar();
  // Get the app out of the way so the helper is working on the sharer's desktop, not on this window.
  if (alive(mainWindow)) mainWindow.minimize();
  return { granted: true, reason: null };
}

// macOS only lets an app see the screen after the user allows Screen Recording for it.
async function explainCaptureBlocked() {
  if (autoAnswer || !alive(mainWindow)) return;
  const mac = process.platform === 'darwin';
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: mac ? ['Open Settings', 'Close'] : ['Close'],
    defaultId: 0,
    title: 'JITRemote',
    message: 'JITRemote cannot see your screen yet',
    detail: mac
      ? 'Allow JITRemote under System Settings > Privacy & Security > Screen & System Audio Recording, then quit and reopen the app.'
      : 'Your computer refused screen capture. Restart the app and try again.',
  });
  if (mac && response === 0) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
}

function pickSource(sources) {
  if (autoAnswer) return Promise.resolve(sources.find(source => source.id.startsWith('screen:')) || null);
  return new Promise(resolve => {
    pickerWindow = new BrowserWindow({
      parent: mainWindow, modal: true, width: 760, height: 560, resizable: false, minimizable: false, maximizable: false, title: 'Choose what to share',
      webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, sandbox: true },
    });
    pickerWindow.setMenuBarVisibility(false);
    let chosen = null;
    const items = sources.map(source => ({ id: source.id, name: source.name, screen: source.id.startsWith('screen:'), thumbnail: source.thumbnail.toDataURL() }));
    const onChoose = (event, id) => { if (pickerWindow && event.sender === pickerWindow.webContents) { chosen = id; pickerWindow.close(); } };
    const onList = event => (pickerWindow && event.sender === pickerWindow.webContents ? items : []);
    ipcMain.on('picker:choose', onChoose);
    ipcMain.handle('picker:list', onList);
    pickerWindow.on('closed', () => {
      ipcMain.removeListener('picker:choose', onChoose);
      ipcMain.removeHandler('picker:list');
      pickerWindow = null;
      resolve(sources.find(source => source.id === chosen) || null);
    });
    pickerWindow.loadFile(path.join(__dirname, 'picker.html'));
  });
}

// Which display a chosen screen source is. The capture list and the display list normally share ids; when a
// system reports ids that do not match, fall back to the only display, then to the position in the list,
// rather than leaving the sharer with a screen nobody can control.
function resolveDisplay(source, sources) {
  const displays = screen.getAllDisplays();
  const byId = displays.find(display => String(display.id) === String(source.display_id));
  if (byId) return byId;
  if (displays.length === 1) return displays[0];
  const index = sources.filter(item => item.id.startsWith('screen:')).findIndex(item => item.id === source.id);
  console.warn('Shared screen id did not match a display; matched by position', source.display_id, index);
  return displays[index] || screen.getPrimaryDisplay();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180, height: 820, minWidth: 720, minHeight: 560, title: 'JITRemote', autoHideMenuBar: true,
    // The window is minimised while the helper is in control, and the session must keep running at full speed.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  const contents = mainWindow.webContents;
  contents.on('render-process-gone', () => { revoke('app-reloaded'); endShare(); });
  contents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) { revoke('page-reloaded'); endShare(); } });
  mainWindow.on('closed', () => { revoke('app-closed'); endShare(); mainWindow = null; });
  mainWindow.loadURL(startUrl);
}

// Every window: no pop-ups, no embedded pages, and no leaving. Only the main window may move at all, and only
// within the trusted site.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', event => event.preventDefault());
  const stay = (event, url) => { if (!(alive(mainWindow) && contents === mainWindow.webContents && sameOrigin(url))) event.preventDefault(); };
  contents.on('will-navigate', stay);
  contents.on('will-redirect', stay);
});

app.whenReady().then(() => {
  if (smokeTest) { console.log(`JITRemote ${app.getVersion()} starts and loads its input module`); app.exit(0); return; }
  if (process.platform === 'darwin') console.log('macOS screen recording access:', systemPreferences.getMediaAccessStatus('screen'), 'accessibility:', systemPreferences.isTrustedAccessibilityClient(false));
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    // Screen capture is 'media' with no media types; the voice-call mic is 'media' with ['audio']. The camera stays off.
    const types = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    const screenCapture = permission === 'display-capture' || (permission === 'media' && types.length === 0);
    const microphone = permission === 'media' && types.includes('audio') && !types.includes('video');
    const allowed = (screenCapture || microphone) && sameOrigin(details.requestingUrl);
    if (!allowed) console.warn('Refused permission request', permission, details.mediaTypes || '', details.requestingUrl);
    callback(allowed);
  });
  ses.setPermissionCheckHandler((contents, permission, origin, details) => {
    const microphone = (permission === 'media' && details?.mediaType === 'audio') || permission === 'microphone';
    return sameOrigin(origin) && (permission === 'display-capture' || microphone);
  });
  // The page never needs to save a file, so nothing it or anyone else starts is ever downloaded.
  ses.on('will-download', event => event.preventDefault());
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    // Electron refuses the page's request when no video is given, and reports it by throwing here.
    const refuse = () => { try { callback({}); } catch { /* The page's getDisplayMedia rejects. */ } };
    if (pickerWindow || !sameOrigin(request.securityOrigin || request.frame?.url)) { refuse(); return; }
    revoke('new-share');
    endShare();
    let sources;
    try {
      sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } });
    } catch (error) {
      console.error('Could not list screens', error);
      // Automated checks run where screen recording is not allowed: stand in the app's own window for the
      // primary screen. Dry run only, so nothing real is controlled.
      if (autoAnswer && request.frame) { sharedDisplayId = String(screen.getPrimaryDisplay().id); callback({ video: request.frame }); return; }
      refuse();
      explainCaptureBlocked();
      return;
    }
    const source = await pickSource(sources);
    if (!source) { refuse(); return; }
    // Only a whole screen can be controlled or drawn on: a window's position on the desktop can't be mapped reliably.
    sharedDisplayId = source.id.startsWith('screen:') ? String(resolveDisplay(source, sources).id) : null;
    callback({ video: source });
  });

  ipcMain.handle('remote:capabilities', event => fromPage(event) ? { app: true, platform: process.platform, version: app.getVersion(), dryRun, overlay: true } : null);
  ipcMain.handle('remote:shared-target', event => fromPage(event) ? (sharedDisplayId ? 'screen' : 'window') : null);
  const guideArg = (name, platform) => (typeof name === 'string' && name.trim() && name.length <= 60) ? { name: name.trim(), platform: platform === 'mac' ? 'mac' : 'other' } : null;
  // The sharer tapped Allow on the page: that is the consent, so clear any earlier Stop and turn control on.
  ipcMain.handle('remote:allow-control', (event, name, platform) => {
    const next = fromPage(event) && guideArg(name, platform);
    if (!next) return { granted: false, reason: 'invalid' };
    guide = next;
    memberStopped = false;
    return grantControl();
  });
  // The helper takes control again after pointing, within a session the sharer already allowed. A sharer Stop
  // still blocks this until they tap Allow again.
  ipcMain.handle('remote:request-control', (event, name, platform) => {
    const next = fromPage(event) && guideArg(name, platform);
    if (!next) return { granted: false, reason: 'invalid' };
    guide = next;
    return grantControl();
  });
  // The helper told the sharer which platform it is on, so a Mac helper's Command maps to Control.
  ipcMain.on('remote:guide-platform', (event, platform) => { if (fromPage(event)) guide.platform = platform === 'mac' ? 'mac' : 'other'; });
  ipcMain.on('remote:input', (event, message) => { if (fromPage(event)) injector.handle(message); });
  // Pointer and drawings are only shown while a whole screen is shared, which the sharer chose in the picker.
  const withinMarkRate = createLimiter(400);
  ipcMain.on('remote:annotate', (event, message) => {
    if (!fromPage(event) || !sharedDisplay()) return;
    const mark = validateMark(message);
    if (mark && withinMarkRate()) showMark(mark);
  });
  ipcMain.on('remote:clear-marks', event => { if (fromPage(event)) clearMarks(); });
  ipcMain.on('remote:revoke', (event, reason) => { if (fromPage(event)) revoke(typeof reason === 'string' ? reason.slice(0, 40) : 'stopped'); });
  ipcMain.on('remote:share-ended', event => { if (fromPage(event)) { revoke('sharing-stopped'); endShare(); } });
  // The page reports when it asks the sharer a question; bring the app forward so they can answer it.
  ipcMain.on('remote:blocked', (event, blocked) => {
    if (!fromPage(event)) return;
    pageBlocked = Boolean(blocked);
    if (pageBlocked) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
    // Once answered, step aside again so the helper's clicks and keys reach the desktop, not this window.
    else if (control.granted && !mainWindow.isMinimized()) mainWindow.minimize();
  });
  ipcMain.on('bar:stop', event => { if (alive(barWindow) && event.sender === barWindow.webContents) revoke('member-stopped'); });
  ipcMain.on('bar:open', event => {
    if (!alive(barWindow) || event.sender !== barWindow.webContents || !alive(mainWindow)) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  screen.on('display-removed', () => { if (sharedDisplayId != null && !sharedDisplay()) { revoke('display-removed'); endShare(); } });
  screen.on('display-metrics-changed', () => {
    const display = sharedDisplay();
    if (display && alive(overlayWindow)) overlayWindow.setBounds(overlayBounds(display));
  });
  createWindow();
});

app.on('second-instance', () => { if (alive(mainWindow)) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
