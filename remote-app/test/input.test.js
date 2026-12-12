const test = require('node:test');
const assert = require('node:assert/strict');
const { validateInput, validateMark, toDip, createLimiter, createInjector } = require('../input');
const { keyFor } = require('../keys');

const recorder = () => {
  const calls = [];
  const record = name => async (...args) => { calls.push([name, ...args]); };
  return { calls, backend: { move: record('move'), press: record('press'), release: record('release'), scroll: record('scroll'), keyDown: record('keyDown'), keyUp: record('keyUp') } };
};
const bounds = { x: 1920, y: 0, width: 1280, height: 800 };
const context = (overrides = {}) => () => ({
  allowed: true, keyboardBlocked: false, swapMeta: false,
  toScreen: (x, y) => { const dip = toDip(x, y, bounds); return { dip, screen: { x: dip.x * 2, y: dip.y * 2 } }; },
  isProtected: () => false,
  ...overrides,
});

test('accepts only known input shapes and clamps coordinates', () => {
  assert.deepEqual(validateInput({ kind: 'move', x: 1.4, y: -2 }), { kind: 'move', x: 1, y: 0 });
  assert.deepEqual(validateInput({ kind: 'down', x: 0.5, y: 0.5, button: 2, extra: 'dropped' }), { kind: 'down', x: 0.5, y: 0.5, button: 2 });
  assert.equal(validateInput({ kind: 'down', x: 0.5, y: 0.5, button: 7 }), null);
  assert.equal(validateInput({ kind: 'move', x: Number.NaN, y: 0 }), null);
  assert.equal(validateInput({ kind: 'exec', command: 'calc' }), null);
  assert.deepEqual(validateInput({ kind: 'wheel', x: 0, y: 0, ticksY: 400 }), { kind: 'wheel', x: 0, y: 0, ticksX: 0, ticksY: 20 });
  assert.equal(validateInput({ kind: 'wheel', x: 0, y: 0, ticksY: 0.4 }), null);
  assert.equal(validateInput({ kind: 'key', action: 'tap', code: 'KeyA' }), null);
});

test('maps normalised points onto the shared display, including a second monitor', () => {
  assert.deepEqual(toDip(0, 0, bounds), { x: 1920, y: 0 });
  assert.deepEqual(toDip(1, 1, bounds), { x: 3199, y: 799 });
  assert.deepEqual(toDip(0.5, 0.5, bounds), { x: 2560, y: 400 });
});

test('maps physical keys and swaps Command for Control for a Mac guide', () => {
  assert.equal(keyFor('KeyC'), 'C');
  assert.equal(keyFor('Digit7'), 'Num7');
  assert.equal(keyFor('Enter'), 'Return');
  assert.equal(keyFor('MetaLeft'), 'LeftSuper');
  assert.equal(keyFor('MetaLeft', { swapMeta: true }), 'LeftControl');
  assert.equal(keyFor('__proto__'), null);
  assert.equal(keyFor('Unknown'), null);
});

test('injects clicks at screen coordinates and blocks input without a grant or on protected windows', async () => {
  const { calls, backend } = recorder();
  let allowed = false, protectedArea = false;
  const injector = createInjector(backend, { context: context({ get allowed() { return allowed; }, isProtected: () => protectedArea }) });
  assert.equal(injector.handle({ kind: 'down', x: 0.5, y: 0.5, button: 0 }), 'blocked');
  allowed = true;
  assert.equal(injector.handle({ kind: 'down', x: 0.5, y: 0.5, button: 0 }), 'ok');
  assert.equal(injector.handle({ kind: 'up', x: 0.5, y: 0.5, button: 0 }), 'ok');
  protectedArea = true;
  assert.equal(injector.handle({ kind: 'down', x: 0.5, y: 0.5, button: 0 }), 'blocked');
  assert.equal(injector.handle({ kind: 'move', x: 0.5, y: 0.5 }), 'ok', 'moving over the app is harmless');
  await injector.idle();
  assert.deepEqual(calls, [['move', 5120, 800], ['press', 0], ['move', 5120, 800], ['release', 0], ['move', 5120, 800]]);
});

test('merges queued pointer moves into the latest position', async () => {
  const { calls, backend } = recorder();
  const injector = createInjector(backend, { context: context() });
  for (let i = 0; i <= 10; i++) injector.handle({ kind: 'move', x: i / 10, y: 0 });
  await injector.idle();
  assert.deepEqual(calls, [['move', 6398, 0]]);
});

test('keyboard input is blocked while the app has focus, the stop shortcut cannot be injected, and release lets go of everything', async () => {
  const { calls, backend } = recorder();
  let focused = true;
  const injector = createInjector(backend, { context: context({ get keyboardBlocked() { return focused; } }) });
  assert.equal(injector.handle({ kind: 'key', action: 'down', code: 'Enter' }), 'blocked');
  focused = false;
  injector.handle({ kind: 'key', action: 'down', code: 'ControlLeft' });
  injector.handle({ kind: 'key', action: 'down', code: 'AltLeft' });
  assert.equal(injector.handle({ kind: 'key', action: 'down', code: 'Escape' }), 'blocked');
  injector.handle({ kind: 'down', x: 0, y: 0, button: 0 });
  await injector.releaseAll();
  const released = calls.filter(([name]) => name === 'keyUp' || name === 'release').map(([name, value]) => `${name}:${value}`).sort();
  assert.deepEqual(released, ['keyUp:LeftAlt', 'keyUp:LeftControl', 'release:0']);
});

test('limits how many events a guide can send each second', () => {
  const { backend } = recorder();
  let clock = 0;
  const injector = createInjector(backend, { context: context(), maxPerSecond: 3, now: () => clock });
  const results = [1, 2, 3, 4].map(() => injector.handle({ kind: 'move', x: 0, y: 0 }));
  assert.deepEqual(results, ['ok', 'ok', 'ok', 'rate-limited']);
  clock = 1000;
  assert.equal(injector.handle({ kind: 'move', x: 0, y: 0 }), 'ok');
});

test('accepts only pointer and drawing marks for the on-screen overlay, and keeps them on the screen', () => {
  assert.deepEqual(validateMark({ event: 'point', x: 0.25, y: 0.75, extra: 'dropped' }), { event: 'point', x: 0.25, y: 0.75 });
  assert.deepEqual(validateMark({ event: 'move', x: 7, y: -3 }), { event: 'move', x: 1, y: 0 });
  assert.equal(validateMark({ event: 'erase', x: 0, y: 0 }), null);
  assert.equal(validateMark({ event: 'start', x: '0.5', y: 0.5 }), null);
  assert.equal(validateMark({ event: 'start', x: Number.POSITIVE_INFINITY, y: 0.5 }), null);
  assert.equal(validateMark(null), null);
  assert.equal(validateMark('<svg onload=alert(1)>'), null);
});

test('a limiter refuses calls past its budget and recovers the next second', () => {
  let clock = 0;
  const within = createLimiter(2, () => clock);
  assert.deepEqual([within(), within(), within()], [true, true, false]);
  clock = 1000;
  assert.equal(within(), true);
});

test('input the operating system refuses is reported, and later input still runs', async () => {
  const { calls, backend } = recorder();
  const failures = [];
  backend.press = async () => { throw new Error('refused'); };
  const injector = createInjector(backend, { context: context(), onError: error => failures.push(error.message) });
  injector.handle({ kind: 'down', x: 0, y: 0, button: 0 });
  injector.handle({ kind: 'move', x: 1, y: 1 });
  await injector.idle();
  assert.deepEqual(failures, ['refused']);
  assert.deepEqual(calls.at(-1), ['move', 6398, 1598]);
});
