// Validates what a helper sends and turns it into OS input. Kept free of Electron so it can be tested with node:test.
const { keyFor } = require('./keys');

const buttons = [0, 1, 2];
const markEvents = ['point', 'start', 'move', 'finish'];
const clamp01 = value => Math.min(1, Math.max(0, value));
const finite = value => typeof value === 'number' && Number.isFinite(value);

// Returns a clean copy of a helper input message, or null when it is not one we accept.
function validateInput(message) {
  if (!message || typeof message !== 'object') return null;
  const { kind } = message;
  if (kind === 'move' || kind === 'down' || kind === 'up' || kind === 'wheel') {
    if (!finite(message.x) || !finite(message.y)) return null;
    const point = { kind, x: clamp01(message.x), y: clamp01(message.y) };
    if (kind === 'down' || kind === 'up') {
      if (!buttons.includes(message.button)) return null;
      point.button = message.button;
    }
    if (kind === 'wheel') {
      const ticks = value => finite(value) ? Math.max(-20, Math.min(20, Math.trunc(value))) : 0;
      point.ticksX = ticks(message.ticksX);
      point.ticksY = ticks(message.ticksY);
      if (!point.ticksX && !point.ticksY) return null;
    }
    return point;
  }
  if (kind === 'key') {
    if ((message.action !== 'down' && message.action !== 'up') || typeof message.code !== 'string' || message.code.length > 32) return null;
    return { kind, action: message.action, code: message.code };
  }
  return null;
}

// Returns a clean copy of a pointer or drawing mark for the on-screen overlay, or null when it is not one.
function validateMark(message) {
  if (!message || typeof message !== 'object' || !markEvents.includes(message.event)) return null;
  if (!finite(message.x) || !finite(message.y)) return null;
  return { event: message.event, x: clamp01(message.x), y: clamp01(message.y) };
}

// Normalised 0..1 coordinates on the shared display to a desktop point in DIPs.
function toDip(x, y, bounds) {
  return { x: Math.round(bounds.x + x * (bounds.width - 1)), y: Math.round(bounds.y + y * (bounds.height - 1)) };
}
function inside(point, rect) {
  return point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height;
}

// Counts calls in one-second windows; returns false once a window is full.
function createLimiter(maxPerSecond, now = () => Date.now()) {
  let windowStart = now(), windowCount = 0;
  return () => {
    const at = now();
    if (at - windowStart >= 1000) { windowStart = at; windowCount = 0; }
    windowCount += 1;
    return windowCount <= maxPerSecond;
  };
}

// Drives a backend ({ move, press, release, scroll, keyDown, keyUp }) one call at a time. Pointer moves that
// arrive while an earlier call is still running are merged so the cursor never lags behind the helper.
// `context()` is read for every message and decides whether input may reach the OS at all. `onError` hears
// about input the operating system refused, so the app can tell both people instead of failing silently.
function createInjector(backend, { context, maxPerSecond = 300, now = () => Date.now(), onError = error => console.error('Input failed', error) }) {
  const pressedButtons = new Set();
  const pressedKeys = new Set();
  let queue = Promise.resolve();
  let pendingMove = null;
  const withinRate = createLimiter(maxPerSecond, now);

  const run = task => { queue = queue.then(task).catch(onError); return queue; };

  function handle(raw) {
    const message = validateInput(raw);
    if (!message) return 'invalid';
    const ctx = context();
    if (!ctx.allowed) return 'blocked';
    if (!withinRate()) return 'rate-limited';
    if (message.kind === 'key') {
      if (ctx.keyboardBlocked) return 'blocked';
      const key = keyFor(message.code, { swapMeta: ctx.swapMeta });
      if (!key) return 'invalid';
      if (message.action === 'down') {
        // Only the sharer's own keyboard may use the stop shortcut.
        if (key === 'Escape' && [...pressedKeys].some(k => k.endsWith('Control')) && [...pressedKeys].some(k => k.endsWith('Alt'))) return 'blocked';
        pressedKeys.add(key);
        run(() => backend.keyDown(key));
      } else if (pressedKeys.delete(key)) run(() => backend.keyUp(key));
      return 'ok';
    }
    const point = ctx.toScreen(message.x, message.y);
    if (message.kind !== 'move' && ctx.isProtected(point.dip)) return 'blocked';
    if (message.kind === 'move') {
      if (pendingMove) { pendingMove.point = point.screen; return 'ok'; }
      pendingMove = { point: point.screen };
      run(() => { const { point: target } = pendingMove; pendingMove = null; return backend.move(target.x, target.y); });
      return 'ok';
    }
    run(() => backend.move(point.screen.x, point.screen.y));
    if (message.kind === 'down') { pressedButtons.add(message.button); run(() => backend.press(message.button)); }
    if (message.kind === 'up' && pressedButtons.delete(message.button)) run(() => backend.release(message.button));
    if (message.kind === 'wheel') run(() => backend.scroll(message.ticksX, message.ticksY));
    return 'ok';
  }

  // Lets go of anything still held so a helper who lost control cannot leave a key or button stuck down.
  function releaseAll() {
    pendingMove = null;
    for (const button of pressedButtons) run(() => backend.release(button));
    for (const key of pressedKeys) run(() => backend.keyUp(key));
    pressedButtons.clear(); pressedKeys.clear();
    return queue;
  }

  return { handle, releaseAll, idle: () => queue };
}

module.exports = { validateInput, validateMark, toDip, inside, createLimiter, createInjector };
