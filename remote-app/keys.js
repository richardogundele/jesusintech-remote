// Maps KeyboardEvent.code (a physical key position) to a nut-js Key name. Sending positions rather than
// characters lets the member's own keyboard layout decide what each key types, as remote desktop tools do.
const map = {
  Escape: 'Escape', Backspace: 'Backspace', Tab: 'Tab', Enter: 'Return', NumpadEnter: 'Enter', Space: 'Space',
  Minus: 'Minus', Equal: 'Equal', BracketLeft: 'LeftBracket', BracketRight: 'RightBracket', Backslash: 'Backslash',
  Semicolon: 'Semicolon', Quote: 'Quote', Backquote: 'Grave', Comma: 'Comma', Period: 'Period', Slash: 'Slash',
  CapsLock: 'CapsLock', ShiftLeft: 'LeftShift', ShiftRight: 'RightShift', ControlLeft: 'LeftControl', ControlRight: 'RightControl',
  AltLeft: 'LeftAlt', AltRight: 'RightAlt', MetaLeft: 'LeftSuper', MetaRight: 'RightSuper', ContextMenu: 'Menu',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Insert: 'Insert', Delete: 'Delete',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', PrintScreen: 'Print', ScrollLock: 'ScrollLock',
  Pause: 'Pause', NumLock: 'NumLock', NumpadAdd: 'Add', NumpadSubtract: 'Subtract', NumpadMultiply: 'Multiply',
  NumpadDivide: 'Divide', NumpadDecimal: 'Decimal', NumpadEqual: 'NumPadEqual',
};
for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') map[`Key${letter}`] = letter;
for (let digit = 0; digit <= 9; digit++) { map[`Digit${digit}`] = `Num${digit}`; map[`Numpad${digit}`] = `NumPad${digit}`; }
for (let n = 1; n <= 24; n++) map[`F${n}`] = `F${n}`;

// A Mac guide presses Command where a Windows member expects Control (copy, paste, undo).
function keyFor(code, { swapMeta = false } = {}) {
  if (swapMeta && code === 'MetaLeft') return 'LeftControl';
  if (swapMeta && code === 'MetaRight') return 'RightControl';
  return Object.hasOwn(map, code) ? map[code] : null;
}

module.exports = { keyFor, codes: Object.keys(map) };
