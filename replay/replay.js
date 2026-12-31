const output = document.querySelector('#output');
const stages = document.querySelector('#stages');
const recorded = document.querySelector('#recorded');

function node(tag, title = '') {
  const element = document.createElement(tag);
  element.textContent = title;
  return element;
}

function table(columns, rows) {
  const box = node('div');
  box.className = 'table';
  const grid = node('table');
  const headings = grid.createTHead().insertRow();
  for (const title of columns) {
    const cell = node('th', title);
    cell.scope = 'col';
    headings.append(cell);
  }
  const body = grid.createTBody();
  for (const row of rows) {
    const item = body.insertRow();
    for (const value of row) item.append(node('td', String(value ?? '—')));
  }
  box.append(grid);
  return box;
}

function timeline(events) {
  const section = node('div');
  section.className = 'timeline';
  const label = node('label', 'Failure timeline');
  label.htmlFor = 'position';
  const scrubber = node('input');
  scrubber.id = 'position';
  scrubber.type = 'range';
  scrubber.min = '0';
  scrubber.max = String(events.length - 1);
  scrubber.value = '0';
  const detail = node('p');
  detail.setAttribute('aria-live', 'polite');
  function update() {
    const index = Number(scrubber.value);
    const event = events[index];
    detail.textContent = `Event ${index + 1} of ${events.length} · ${event.type}${event.action ? ' · ' + event.action : ''}${event.status ? ' · ' + event.status : ''} · ${new Date(event.at).toISOString()}`;
  }
  scrubber.addEventListener('input', update);
  const controls = node('div');
  controls.append(scrubber);
  section.append(label, controls, detail);
  update();
  return section;
}

function images() {
  const area = node('div');
  area.className = 'images';
  for (const [key, label] of [['baseline', 'Approved baseline'], ['changed', 'Changed fixture'], ['diff', 'Computed pixel diff']]) {
    const image = node('img');
    image.src = './' + key + '.png';
    image.alt = label + ' from the recorded Chromium fixture run';
    const figure = node('figure');
    figure.append(node('figcaption', label), image);
    area.append(figure);
  }
  return area;
}

try {
  const response = await fetch('./recording.json');
  if (!response.ok) throw new Error('Missing recording');
  const data = await response.json();
  recorded.textContent = `Captured ${new Date(data.recordedAt).toISOString().slice(0, 10)} · ${data.engine} · Bundled fixture`;
  const views = [
    ['Discovery', () => [node('p', `${data.pages.length} routes discovered and ${data.drafts} draft tests generated.`),
      table(['Route', 'HTTP status', 'Elements'], data.pages.map(item => [item.path, item.status, item.elements]))]],
    ['Browser run', () => [table(['Test', 'Result', 'Duration', 'Evidence'], data.cases.map(item => [item.name, item.status, item.duration + ' ms', item.error])),
      timeline(data.events)]],
    ['API Studio', () => [table(['Request', 'HTTP status', 'Result', 'Duration'], data.api.map(item => [item.method + ' ' + item.name, item.httpStatus, item.status, item.duration + ' ms']))]],
    ['Accessibility', () => [table(['Rule', 'Impact', 'Remediation'], data.accessibility.map(item => [item.rule, item.impact, item.help]))]],
    ['Visual regression', () => [node('p', `${data.visual.difference.toFixed(2)}% changed · ${data.visual.pixels.toLocaleString()} pixels`), images()]]
  ];
  function show(index) {
    const [name, render] = views[index];
    const title = node('h2', name);
    title.id = 'stage-title';
    output.replaceChildren(title, ...render());
    Array.from(stages.children).forEach((control, position) => control.setAttribute('aria-pressed', String(position === index)));
  }
  for (const [index, [name]] of views.entries()) {
    const control = node('button', name);
    control.type = 'button';
    control.addEventListener('click', () => show(index));
    stages.append(control);
  }
  show(0);
} catch {
  const message = node('h2', 'The recording could not be loaded.');
  message.id = 'stage-title';
  output.replaceChildren(message);
}
