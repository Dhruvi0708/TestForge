type RecordId = { id: string; created: string };
type Project = RecordId & { name: string };
type Environment = Project & { url: string };
type Locator = { by: string; role?: string; value: string };
type Step = { type: string; path?: string; target?: Locator; value?: string; ms?: number; reason?: string };
type Scenario = Project & { steps: Step[]; origin: string; approved: boolean };
type Suite = Project & { tests: string[] };
type Job = RecordId & { kind: string; status: string; url: string; error?: string; caseCount?: number };
type Result = RecordId & { job: string; name: string; test: string; engine: string; status: string; category?: string; duration?: number; attempt: number; error?: string; artifacts?: string[] };
type Page = { job: string; path: string; status: number; elements: Array<{ tag: string; target?: Locator }>; issues: { console: unknown[]; network: unknown[] } };
type TimelineEvent = { at: string; type: string; payload: { result?: string } };
type Data = { project: Project; environments: Environment[]; tests: Scenario[]; suites: Suite[]; jobs: Job[]; results: Result[]; pages: Page[] };

const main = document.querySelector<HTMLElement>('#main')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const nav = document.querySelector<HTMLElement>('#navigation')!;
const projectSelect = document.querySelector<HTMLSelectElement>('#projects')!;
const tabs = ['Overview', 'Environments', 'Discovery', 'Tests', 'Suites', 'Runs'] as const;
let tab: typeof tabs[number] = 'Overview';
let selected = localStorage.getItem('testforge-project') || '';
let projects: Project[] = [];
let data: Data | undefined;
let stream: EventSource | undefined;
let renderVersion = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, content = '', css = '') {
  const node = document.createElement(tag);
  node.textContent = content;
  node.className = css;
  return node;
}
function notify(message: string, error = false) {
  notice.textContent = message;
  notice.dataset.error = String(error);
  notice.hidden = !message;
}
async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (response.status === 204) return undefined as T;
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || 'Request failed');
  return value as T;
}
function button(text: string, action: () => void | Promise<void>, css = '') {
  const node = el('button', text, css);
  node.type = 'button';
  node.onclick = async () => {
    node.disabled = true;
    notify('');
    try { await action(); } catch (error) { notify((error as Error).message, true); }
    finally { node.disabled = false; }
  };
  return node;
}
function link(text: string, url: string) {
  const node = el('a', text);
  node.href = url;
  return node;
}
function field(title: string, input: HTMLElement) {
  const label = el('label', title);
  label.append(input);
  return label;
}
function input(value = '', type = 'text') {
  const node = el('input');
  node.type = type;
  node.value = value;
  return node;
}
function select(values: Array<[string, string]>, selectedValue?: string) {
  const node = el('select');
  for (const [value, title] of values) node.add(new Option(title, value, false, value === selectedValue));
  return node;
}
function check(title: string, checked = false) {
  const control = input('', 'checkbox');
  control.checked = checked;
  const label = el('label', '', 'check');
  label.append(control, document.createTextNode(title));
  return { label, control };
}
function badge(status: string) {
  const node = el('span', status, 'badge');
  node.dataset.status = status;
  return node;
}
function panel(title: string, ...nodes: HTMLElement[]) {
  const section = el('section', '', 'panel');
  section.append(el('h2', title), ...nodes);
  return section;
}
function row(...nodes: HTMLElement[]) {
  const node = el('div', '', 'row');
  node.append(...nodes);
  return node;
}
function fields(...nodes: HTMLElement[]) {
  const node = row(...nodes);
  node.className = 'fields';
  return node;
}
function table(headers: string[], rows: Array<Array<string | HTMLElement>>, empty: string) {
  if (!rows.length) return el('p', empty, 'muted');
  const wrap = el('div', '', 'table-wrap');
  const node = el('table');
  node.createTHead().insertRow().append(...headers.map(header => {
    const cell = el('th', header);
    cell.scope = 'col';
    return cell;
  }));
  const body = node.createTBody();
  for (const columns of rows) {
    const tr = body.insertRow();
    for (const value of columns) tr.insertCell().append(value);
  }
  wrap.append(node);
  return wrap;
}

async function load() {
  const version = ++renderVersion;
  try {
    projects = await api<Project[]>('/projects');
    if (version !== renderVersion) return;
    if (!projects.some(project => project.id === selected)) selected = projects[0]?.id || '';
    const next = selected ? await api<Data>('/projects/' + selected) : undefined;
    if (version !== renderVersion) return;
    stream?.close();
    data = next;
    projectSelect.replaceChildren(...projects.map(project => new Option(project.name, project.id)));
    projectSelect.disabled = !projects.length;
    projectSelect.value = selected;
    localStorage.setItem('testforge-project', selected);
    render();
    const active = data?.jobs.find(job => ['running', 'queued'].includes(job.status));
    if (active) {
      stream = new EventSource('/api/jobs/' + active.id + '/stream');
      stream.onmessage = event => {
        const item = JSON.parse(event.data) as TimelineEvent;
        const live = main.querySelector('#live-events');
        if (!live) return;
        live.prepend(el('p', item.at.slice(11, 19) + '  ' + item.type + '  ' + JSON.stringify(item.payload)));
        while (live.children.length > 20) live.lastElementChild?.remove();
      };
      stream.addEventListener('done', () => { stream?.close(); void load(); });
    }
  } catch (error) {
    main.replaceChildren(el('h1', 'Workspace unavailable'), button('Retry', load));
    notify((error as Error).message, true);
  } finally {
    if (version === renderVersion) main.setAttribute('aria-busy', 'false');
  }
}
const projectPath = () => '/projects/' + selected;
const current = () => data!;
const date = (value: string) => new Date(value).toLocaleString();
const statusText = (job: Job) => job.error ? job.status + ' · ' + job.error : job.status;

function newProject() {
  const title = input();
  main.replaceChildren(el('h1', 'New project'), panel('Project details', fields(field('Name', title), button('Create project', async () => {
    const project = await api<Project>('/projects', 'POST', { name: title.value });
    selected = project.id;
    tab = 'Environments';
    await load();
  }, 'primary'))));
  title.focus();
}
function overview() {
  const { project, jobs, pages, results, tests } = current();
  const final = new Map<string, Result>();
  for (const result of results) {
    const key = [result.job, result.test, result.engine].join('/');
    if (!final.has(key)) final.set(key, result);
  }
  const assessed = [...final.values()].filter(result => ['passed', 'failed'].includes(result.status));
  const passed = assessed.filter(result => result.status === 'passed').length;
  const average = assessed.length ? Math.round(assessed.reduce((sum, result) => sum + (result.duration || 0), 0) / assessed.length) : 0;
  const discovery = jobs.find(job => job.kind === 'discovery' && job.status === 'completed');
  const scope = pages.filter(page => page.job === discovery?.id);
  const covered = new Set(tests.filter(test => test.approved).flatMap(test => test.steps.flatMap(step => step.path ? [step.path] : [])));
  const metrics = el('div', '', 'grid-panels');
  metrics.append(...[
    ['Approved tests', String(tests.filter(test => test.approved).length)],
    ['Pass rate', assessed.length ? Math.round(passed * 100 / assessed.length) + '%' : '—'],
    ['Average case duration', assessed.length ? average + ' ms' : '—'],
    ['Discovered routes covered', scope.length ? scope.filter(page => covered.has(page.path)).length + ' / ' + scope.length : '—']
  ].map(([label, value]) => panel(label, el('p', value, 'metric'))));
  const categories = new Map<string, number>();
  const failures = assessed.filter(result => result.status === 'failed');
  for (const item of failures) {
    const category = item.category || 'execution';
    categories.set(category, (categories.get(category) || 0) + 1);
  }
  const title = input(project.name);
  main.append(metrics,
    panel('Browser comparison', table(['Browser', 'Passed', 'Failed'], ['chromium','firefox','webkit'].map(engine => [
      engine, String(assessed.filter(result => result.engine === engine && result.status === 'passed').length),
      String(failures.filter(result => result.engine === engine).length)
    ]), 'No results')),
    panel('Failure categories', table(['Category', 'Count'], [...categories].map(([category, count]) => [category, String(count)]), 'No failed cases')),
    panel('Recent failures', resultsTable(failures.slice(0, 8))),
    panel('Project settings', fields(field('Project name', title), button('Save name', async () => {
      await api(projectPath(), 'PATCH', { name: title.value });
      await load();
      notify('Project renamed');
    })))
  );
}
function environments() {
  const { environments } = current();
  function editor(environment?: Environment) {
    const title = input(environment?.name || '');
    const url = input(environment?.url || 'http://127.0.0.1:3471', 'url');
    const authorized = check('I own this site or have permission to test it');
    return fields(field('Name', title), field('Loopback URL', url), authorized.label, button(environment ? 'Save environment' : 'Add environment', async () => {
      await api(projectPath() + '/environments' + (environment ? '/' + environment.id : ''), environment ? 'PUT' : 'POST',
        { name: title.value, url: url.value, authorized: authorized.control.checked });
      await load();
      notify('Environment saved');
    }, 'primary'));
  }
  main.append(panel('Connect an environment', editor()));
  for (const environment of environments) main.append(panel(environment.name, editor(environment)));
}
function environmentSelect() {
  return select(current().environments.map(item => [item.id, item.name + ' · ' + item.url]));
}
function discovery() {
  const { environments, jobs, pages } = current();
  const environment = environmentSelect();
  const depth = input('2', 'number');
  const limit = input('15', 'number');
  main.append(panel('Discover routes', environments.length ? fields(field('Environment', environment), field('Depth (0–5)', depth),
    field('Page limit (1–50)', limit), button('Start discovery', async () => {
      await api(projectPath() + '/discovery', 'POST', { environment: environment.value, depth: depth.valueAsNumber, limit: limit.valueAsNumber });
      await load();
    }, 'primary')) : el('p', 'Add an environment to start discovery.', 'muted')));
  for (const job of jobs.filter(job => job.kind === 'discovery')) {
    const discovered = pages.filter(page => page.job === job.id);
    const actions = row(el('span', statusText(job) + ' · ' + date(job.created), 'muted'));
    if (['queued','running'].includes(job.status)) actions.append(cancel(job));
    else if (discovered.length) actions.append(button('Generate draft tests', async () => {
      const tests = await api<Scenario[]>(projectPath() + '/generate', 'POST', { job: job.id });
      tab = 'Tests';
      await load();
      notify(tests.length + ' draft tests generated');
    }, 'primary'));
    main.append(panel(job.url, actions, table(['Route', 'HTTP', 'Elements', 'Issues'], discovered.map(page => {
      const details = el('details');
      details.append(el('summary', String(page.elements.length)));
      for (const item of page.elements) details.append(el('p', item.tag + (item.target ? ' · ' + item.target.by + ' · ' + item.target.value : '')));
      return [page.path, String(page.status || 'Unavailable'), details, String(page.issues.console.length + page.issues.network.length)];
    }), 'No pages recorded yet')));
  }
}

const stepTypes = ['navigate','availability','click','fill','select','wait','visible','text','invalid','consoleClean','networkClean'];
function builder(existing?: Scenario) {
  const title = input(existing?.name || '');
  const list = el('div');
  const readers = new Map<HTMLElement, () => Step>();
  function add(step: Step) {
    const wrapper = el('div', '', 'step');
    const kind = select(stepTypes.map(type => [type, type]), step.type);
    const controls = fields(field('Action', kind));
    const options = fields();
    const remove = button('Remove step', () => { readers.delete(wrapper); wrapper.remove(); });
    const up = button('Move up', () => {
      if (wrapper.previousElementSibling) list.insertBefore(wrapper, wrapper.previousElementSibling);
    });
    wrapper.append(controls, options);
    controls.append(up, remove);
    const setup = (source: Step) => {
      options.replaceChildren();
      const path = input(source.path || '/');
      const value = input(source.value || '');
      const ms = input(String(source.ms || 300), 'number');
      const by = select(['role','label','testId','id'].map(item => [item, item]), source.target?.by || 'label');
      const role = select(['link','button','textbox','checkbox','combobox'].map(item => [item, item]), source.target?.role);
      const target = input(source.target?.value || '');
      const reason = select(['valueMissing','tooShort','tooLong','typeMismatch','rangeUnderflow','rangeOverflow'].map(item => [item, item]), source.reason);
      if (['navigate','availability'].includes(kind.value)) options.append(field('Path', path));
      if (kind.value === 'wait') options.append(field('Milliseconds', ms));
      if (['visible','click','fill','select','text','invalid'].includes(kind.value)) {
        const roleField = field('Role', role);
        roleField.hidden = by.value !== 'role';
        by.onchange = () => { roleField.hidden = by.value !== 'role'; };
        options.append(field('Locator strategy', by), roleField, field('Locator value', target));
      }
      if (['fill','select','text'].includes(kind.value)) options.append(field('Value', value));
      if (kind.value === 'invalid') options.append(field('Native validity flag', reason));
      readers.set(wrapper, () => ({
        type: kind.value, path: path.value, value: value.value, ms: ms.valueAsNumber, reason: reason.value,
        target: { by: by.value, value: target.value, ...(by.value === 'role' ? { role: role.value } : {}) }
      }));
    };
    kind.onchange = () => setup({ type: kind.value });
    setup(step);
    list.append(wrapper);
  }
  for (const step of existing?.steps || [{ type: 'navigate', path: '/' }]) add(step);
  const box = panel(existing ? 'Edit test' : 'Build a test', fields(field('Test name', title)), list, row(
    button('Add step', () => add({ type: 'visible' })),
    button('Save draft', async () => {
      const steps = Array.from(list.children, child => readers.get(child as HTMLElement)!());
      if (existing) await api('/tests/' + existing.id, 'PATCH', { name: title.value, steps });
      else await api(projectPath() + '/tests', 'POST', { name: title.value, origin: 'manual', steps });
      await load();
      notify('Draft saved');
    }, 'primary')
  ));
  return box;
}

function filtered(search: HTMLInputElement, update: () => void) { search.addEventListener('input', update); }
function tests() {
  const search = input('', 'search');
  const state = select([['','All states'],['draft','Draft'],['approved','Approved']]);
  const content = el('div');
  const editor = el('div');
  const update = () => content.replaceChildren(table(['Test', 'Basis', 'State', 'Actions'], current().tests.filter(test =>
    test.name.toLowerCase().includes(search.value.toLowerCase()) && (!state.value || (test.approved ? 'approved' : 'draft') === state.value)).map(test => [
    test.name, test.origin, badge(test.approved ? 'approved' : 'draft'), row(
      button('Edit / review', () => { editor.replaceChildren(builder(test)); editor.scrollIntoView({ block: 'nearest' }); }),
      button(test.approved ? 'Reopen' : 'Approve', async () => { await api('/tests/' + test.id, 'PATCH', { approved: !test.approved }); await load(); }),
      link('Export', '/api/tests/' + test.id + '/export'),
      button('Delete', async () => {
        if (confirm('Delete this test? Historical results are retained.')) { await api('/tests/' + test.id, 'DELETE'); await load(); }
      })
    )
  ]), 'No matching tests'));
  filtered(search, update);
  state.onchange = update;
  update();
  main.append(panel('Test library', fields(field('Search tests', search), field('State', state),
    button('New test', () => editor.replaceChildren(builder()), 'primary')), content), editor);
}
function selections(tests: Scenario[], ids: string[] = []) {
  const controls = tests.map(test => ({ id: test.id, ...check(test.name, ids.includes(test.id)) }));
  const list = row(...controls.map(item => item.label));
  return { list, keys: () => controls.filter(item => item.control.checked).map(item => item.id) };
}
function suites() {
  const editor = el('div');
  const showEditor = (suite?: Suite) => {
    const title = input(suite?.name || '');
    const chosen = selections(current().tests, suite?.tests);
    editor.replaceChildren(panel(suite ? 'Edit suite' : 'Create suite', fields(field('Suite name', title)), chosen.list,
      button('Save suite', async () => {
        await api(suite ? '/suites/' + suite.id : projectPath() + '/suites', suite ? 'PUT' : 'POST',
          { name: title.value, tests: chosen.keys() });
        await load();
      }, 'primary')));
  };
  main.append(panel('Reusable suites', row(button('New suite', () => showEditor(), 'primary')),
    table(['Suite', 'Tests', 'Actions'], current().suites.map(suite => [suite.name, String(suite.tests.length), row(
      button('Edit', () => showEditor(suite)),
      button('Delete', async () => { if (confirm('Delete this suite?')) { await api('/suites/' + suite.id, 'DELETE'); await load(); } })
    )]), 'No suites')), editor);
}

function cancel(job: Job) {
  return button('Cancel', async () => { await api('/jobs/' + job.id + '/cancel', 'POST'); await load(); notify('Cancellation requested'); });
}
function showTimeline(timeline: HTMLElement, events: TimelineEvent[]) {
  if (!events.length) { timeline.textContent = 'No events recorded'; return; }
  const position = input(String(events.length), 'range');
  position.min = '1';
  position.max = String(events.length);
  position.step = '1';
  const timestamp = el('time');
  const history = el('div');
  const entries = events.map(item => el('p', item.at + ' · ' + item.type + ' · ' + JSON.stringify(item.payload)));
  const update = () => {
    const index = position.valueAsNumber;
    const event = events[index - 1];
    position.setAttribute('aria-valuetext', `Event ${index} of ${events.length}: ${event.type}`);
    timestamp.dateTime = event.at;
    timestamp.textContent = event.at;
    for (const [offset, entry] of entries.entries()) entry.hidden = offset >= index;
  };
  history.append(...entries);
  position.oninput = update;
  timeline.replaceChildren(el('h3', 'Bug Time Machine'), row(field('Timeline position', position), timestamp), history);
  update();
}
function resultsTable(results: Result[]) {
  return table(['Test', 'Browser', 'Status', 'Duration', 'Evidence'], results.map(result => {
    const details = el('details');
    const timeline = el('div', '', 'timeline');
    const open = el('summary', 'View evidence');
    details.append(open, el('p', result.error || 'No error captured', 'muted'), row(
      link('Report', '/api/results/' + result.id + '/report'),
      ...(result.artifacts || []).map(file => link(file, '/api/results/' + result.id + '/artifacts/' + file))
    ), timeline);
    details.ontoggle = async () => {
      if (!details.open || timeline.childNodes.length) return;
      timeline.textContent = 'Loading timeline…';
      try {
        const events = await api<TimelineEvent[]>('/jobs/' + result.job + '/events');
        showTimeline(timeline, events.filter(item => item.payload.result === result.id));
      } catch (error) { timeline.textContent = (error as Error).message; }
    };
    return [result.name + (result.attempt > 1 ? ' · attempt ' + result.attempt : ''), result.engine, badge(result.status),
      result.duration === undefined ? '—' : result.duration + ' ms', details];
  }), 'No matching cases yet');
}
function runs() {
  const { environments, tests, suites, jobs, results } = current();
  const environment = environmentSelect();
  const suite = select([['','Choose individual tests'], ...suites.map(item => [item.id, item.name] as [string,string])]);
  const chosen = selections(tests.filter(test => test.approved));
  const engines = ['chromium','firefox','webkit'].map(engine => ({ engine, ...check(engine, true) }));
  const parallel = input('2', 'number');
  const timeout = input('15000', 'number');
  const video = check('Record video');
  const actions = check('Allow interactions and write requests');
  const retry = check('Retry read-only failures once');
  suite.onchange = () => { chosen.list.hidden = Boolean(suite.value); };
  main.append(panel('Run approved tests', !environments.length ? el('p', 'Add an environment first.', 'muted') :
    fields(field('Environment', environment), field('Suite', suite), field('Parallel cases', parallel), field('Case timeout (ms)', timeout)),
    chosen.list, row(...engines.map(item => item.label)), row(video.label, actions.label, retry.label),
    button('Queue run', async () => {
      await api(projectPath() + '/runs', 'POST', {
        environment: environment.value, ...(suite.value ? { suite: suite.value } : { tests: chosen.keys() }),
        browsers: engines.filter(item => item.control.checked).map(item => item.engine), parallel: parallel.valueAsNumber,
        timeout: timeout.valueAsNumber, video: video.control.checked, allowActions: actions.control.checked, retries: Number(retry.control.checked)
      });
      await load();
    }, 'primary')));
  const search = input('', 'search');
  const status = select([['','All statuses'], ...['passed','failed','skipped','cancelled','running'].map(item => [item, item] as [string,string])]);
  const history = el('div');
  const refresh = () => history.replaceChildren(...jobs.filter(job => job.kind === 'run').map(job => {
    const jobResults = results.filter(result => result.job === job.id);
    const toolbar = row(badge(job.status), el('span', job.error || job.url, 'muted'));
    if (['running','queued'].includes(job.status)) toolbar.append(cancel(job));
    else if (jobResults.some(result => result.status === 'failed')) toolbar.append(button('Rerun failed', async () => {
      await api('/jobs/' + job.id + '/rerun', 'POST', { allowActions: actions.control.checked });
      await load();
    }));
    return panel(date(job.created), toolbar, resultsTable(jobResults.filter(result =>
      (!status.value || result.status === status.value) && (result.name + ' ' + result.engine).toLowerCase().includes(search.value.toLowerCase()))));
  }));
  filtered(search, refresh);
  status.onchange = refresh;
  refresh();
  main.append(panel('Run history', fields(field('Search results', search), field('Status', status)), history));
}
function render() {
  nav.replaceChildren(...(data ? tabs.map(item => {
    const control = button(item, () => { tab = item; render(); });
    if (item === tab) control.setAttribute('aria-current', 'page');
    return control;
  }) : []));
  if (!data) { newProject(); return; }
  main.replaceChildren(el('h1', tab === 'Overview' ? data.project.name : tab));
  ({ Overview: overview, Environments: environments, Discovery: discovery, Tests: tests, Suites: suites, Runs: runs })[tab]();
  if (data.jobs.some(job => ['queued','running'].includes(job.status))) {
    const live = el('div', '', 'timeline');
    live.id = 'live-events';
    live.setAttribute('aria-live', 'polite');
    main.append(panel('Live activity', live));
  }
}
projectSelect.onchange = () => { selected = projectSelect.value; tab = 'Overview'; void load(); };
document.querySelector<HTMLButtonElement>('#new-project')!.onclick = newProject;
document.querySelector<HTMLButtonElement>('#toggle')!.onclick = event => {
  const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
  sidebar.hidden = !sidebar.hidden;
  (event.currentTarget as HTMLButtonElement).setAttribute('aria-expanded', String(!sidebar.hidden));
};
void load();
