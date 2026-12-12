function tile(source, label) {
  const button = document.createElement('button');
  button.className = 'source';
  button.type = 'button';
  const image = document.createElement('img');
  image.src = source.thumbnail;
  image.alt = '';
  const name = document.createElement('span');
  name.textContent = label;
  button.append(image, name);
  button.addEventListener('click', () => window.picker.choose(source.id));
  return button;
}

window.picker.list().then(sources => {
  const screens = sources.filter(source => source.screen);
  document.getElementById('screens').append(...screens.map((source, index) => tile(source, screens.length > 1 ? `Screen ${index + 1}` : 'Entire screen')));
  document.getElementById('windows').append(...sources.filter(source => !source.screen).map(source => tile(source, source.name)));
  document.querySelector('button.source')?.focus();
});
document.getElementById('cancel').addEventListener('click', () => window.picker.choose(null));
document.addEventListener('keydown', event => { if (event.key === 'Escape') window.picker.choose(null); });
