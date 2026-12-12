// Draws the helper's pointer and strokes over the shared screen. Positions arrive as 0..1 fractions of the
// screen. The amount kept is capped so a helper cannot fill the screen or slow the computer down.
const marks = document.getElementById('marks');
const pointer = document.getElementById('pointer');
const maxPaths = 200, maxPoints = 2000, pointerIdleMs = 4000;
let current = null, points = 0, hideTimer = null;

function clear() {
  marks.replaceChildren();
  current = null;
  clearTimeout(hideTimer);
  pointer.classList.add('hidden');
}

window.overlay.onClear(clear);
window.overlay.onMark(mark => {
  if (!mark || typeof mark.x !== 'number' || typeof mark.y !== 'number') return;
  const x = Math.min(1, Math.max(0, mark.x)), y = Math.min(1, Math.max(0, mark.y));
  const px = Math.round(x * 10000) / 10, py = Math.round(y * 10000) / 10;
  if (mark.event === 'point') {
    pointer.style.left = `${x * 100}%`;
    pointer.style.top = `${y * 100}%`;
    pointer.classList.remove('hidden');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => pointer.classList.add('hidden'), pointerIdleMs);
  } else if (mark.event === 'start') {
    current = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    // A zero-length line with round caps shows as a dot, so a single click still leaves a mark.
    current.setAttribute('d', `M ${px} ${py} L ${px} ${py}`);
    points = 1;
    marks.append(current);
    while (marks.childElementCount > maxPaths) marks.firstElementChild.remove();
  } else if (mark.event === 'move' && current && points < maxPoints) {
    current.setAttribute('d', `${current.getAttribute('d')} L ${px} ${py}`);
    points += 1;
  } else if (mark.event === 'finish') current = null;
});
