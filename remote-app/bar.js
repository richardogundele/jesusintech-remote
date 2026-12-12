// The bar stays on screen for as long as a whole screen is shared. While the helper is in control it offers
// Stop control; while they can only look, point and draw it says so and opens the app.
const who = document.getElementById('who');
const hint = document.getElementById('hint');
const action = document.getElementById('action');
let mode = 'view';

function render(state) {
  const name = (state && typeof state.name === 'string' && state.name) || 'Your helper';
  mode = state && state.mode === 'control' ? 'control' : 'view';
  document.body.dataset.mode = mode;
  if (mode === 'control') {
    who.textContent = `${name} is controlling your computer`;
    hint.textContent = state.shortcut ? 'Ctrl+Alt+Esc also stops control' : 'Use this button to take back control';
    action.textContent = 'Stop control';
  } else {
    who.textContent = `${name} can see your screen`;
    hint.textContent = 'They can point and draw, not click or type';
    action.textContent = 'Open JITRemote';
  }
}

action.addEventListener('click', () => (mode === 'control' ? window.bar.stop() : window.bar.open()));
window.bar.onState(render);
render(null);
