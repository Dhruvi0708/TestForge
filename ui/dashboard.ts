type RecordId = { id: string; created: string };
type Project = RecordId & { name: string };
type Environment = Project & { url: string; variables?: Record<string, { kind: string; value: string }> };
type Collection = Project & { requests: unknown[] };
type ApiResult = RecordId & { job: string; name: string; method: string; status: string; httpStatus?: number; duration: number; checks: Array<{ name: string; passed: boolean }>; error?: string };
type Locator = { by: string; role?: string; value: string };
type Step = { type: string; path?: string; target?: Locator; value?: string; ms?: number; reason?: string };
type Scenario = Project & { steps: Step[]; origin: string; approved: boolean };
type Suite = Project & { tests: string[] };
type Quality = { status: string; difference?: number; maxDifference?: number; pixels?: number; files?: string[]; count?: number; manualReview?: number; error?: string;
  violations?: Array<{ rule: string; impact: string; description: string; help: string; affected: number; nodes: Array<{ target: string }> }> };
type Job = RecordId & { kind: string; status: string; url: string; error?: string; caseCount?: number; draft?: string;
  options?: { path?: string; engine?: string; name?: string }; outcome?: Quality; baseline?: { job: string; version: number } };
type Result = RecordId & { job: string; name: string; test: string; engine: string; status: string; category?: string; duration?: number; attempt: number; error?: string; artifacts?: string[];
  locatorSuggestion?: { index: number; target: Locator } };
type Page = { job: string; path: string; status: number; elements: Array<{ tag: string; target?: Locator }>; issues: { console: unknown[]; network: unknown[] } };
type TimelineEvent = { at: string; type: string; payload: { result?: string } };
type Data = { project: Project; environments: Environment[]; tests: Scenario[]; suites: Suite[]; jobs: Job[]; results: Result[]; pages: Page[] };

const main = document.querySelector<HTMLElement>('#main')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const nav = document.querySelector<HTMLElement>('#navigation')!;
const projectSelect = document.querySelector<HTMLSelectElement>('#projects')!;
const refreshWorkspace = document.querySelector<HTMLButtonElement>('#refresh-workspace')!;
const tabs = ['Overview', 'Environments', 'Discovery', 'Tests', 'Suites', 'Runs', 'API Studio', 'Visual & A11y', 'Insights'] as const;
let tab: typeof tabs[number] = 'Overview';
let selected = localStorage.getItem('testforge-project') || '';
let projects: Project[] = [];
let data: Data | undefined;
let stream: EventSource | undefined;
let renderVersion = 0;
let editing = false;
let playground = false;
let fixtureVariant = 'baseline';
let pollTimer: ReturnType<typeof setTimeout> | undefined;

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
function jsonInput(value: unknown) {
  const node = el('textarea');
  node.rows = 10;
  node.spellcheck = false;
  node.value = JSON.stringify(value, null, 2);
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
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', 'Table with columns ' + headers.join(', '));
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
  clearTimeout(pollTimer);
  try {
    projects = await api<Project[]>('/projects');
    if (version !== renderVersion) return;
    if (!projects.some(project => project.id === selected)) selected = projects[0]?.id || '';
    const next = selected ? await api<Data>('/projects/' + selected) : undefined;
    if (version !== renderVersion) return;
    stream?.close();
    refreshWorkspace.hidden = true;
    editing = false;
    data = next;
    projectSelect.replaceChildren(...projects.map(project => new Option(project.name, project.id)));
    projectSelect.disabled = !projects.length;
    projectSelect.value = selected;
    localStorage.setItem('testforge-project', selected);
    render();
    const active = data?.jobs.find(job => ['running', 'queued'].includes(job.status));
    if (active) {
      if (playground) {
        async function poll(jobId: string) {
          try {
            const state = await api<Data>(projectPath());
            if (version !== renderVersion) return;
            if (state.jobs.some(job => job.id === jobId && ['running', 'queued'].includes(job.status))) {
              pollTimer = setTimeout(() => void poll(jobId), 2000);
            } else if (editing) {
              refreshWorkspace.hidden = false;
              notify('A job finished. Save your changes or refresh to view the latest results.');
            } else void load();
          } catch (error) {
            if (version !== renderVersion) return;
            notify((error as Error).message, true);
            refreshWorkspace.hidden = false;
          }
        }
        pollTimer = setTimeout(() => void poll(active.id), 2000);
        return;
      }
      const connection = new EventSource('/api/jobs/' + active.id + '/stream');
      stream = connection;
      connection.onmessage = event => {
        const item = JSON.parse(event.data) as TimelineEvent;
        const live = main.querySelector('#live-events');
        if (!live) return;
        live.prepend(el('p', item.at.slice(11, 19) + '  ' + item.type + '  ' + JSON.stringify(item.payload)));
        while (live.children.length > 20) live.lastElementChild?.remove();
      };
      connection.addEventListener('done', () => {
        connection.close();
        if (stream !== connection) return;
        if (editing) {
          refreshWorkspace.hidden = false;
          notify('A job finished. Save your changes or refresh to view the latest results.');
        } else void load();
      });
    }
  } catch (error) {
    if (playground && (error as Error).message === 'Start a playground session') playgroundWelcome();
    else main.replaceChildren(el('h1', 'Workspace unavailable'), button('Retry', load));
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
  const days = input('30', 'number');
  const cleanupState = el('p', '', 'muted');
  const cleanup = async (confirmed: boolean) => {
    const result = await api<{ files: number; bytes: number; failed: number }>(projectPath() + '/artifact-cleanup', 'POST',
      { days: days.valueAsNumber, confirmed });
    const label = `${result.files} artifacts · ${Math.ceil(result.bytes / 1024)} KiB` + (result.failed ? ' · ' + result.failed + ' unavailable' : '');
    if (confirmed) {
      await load();
      notify('Cleanup complete · ' + label, Boolean(result.failed));
    } else cleanupState.textContent = 'Eligible for removal · ' + label;
  };
  main.append(metrics,
    panel('Browser comparison', table(['Browser', 'Passed', 'Failed'], ['chromium','firefox','webkit'].map(engine => [
      engine, String(assessed.filter(result => result.engine === engine && result.status === 'passed').length),
      String(failures.filter(result => result.engine === engine).length)
    ]), 'No results')),
    panel('Failure categories', table(['Category', 'Count'], [...categories].map(([category, count]) => [category, String(count)]), 'No failed cases')),
    panel('Recent failures', resultsTable(failures.slice(0, 8))));
  if (!playground) main.append(
    panel('Artifact retention', fields(field('Keep artifacts for (days)', days),
      button('Preview cleanup', () => cleanup(false)), button('Remove expired artifacts', async () => {
        if (confirm('Permanently remove eligible artifacts? Run records and approved baselines are retained.')) await cleanup(true);
      })), cleanupState),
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
  for (const environment of environments) {
    const variables = jsonInput(environment.variables || {});
    const settings = el('details');
    settings.append(el('summary', 'API variables'), el('p', 'Use {"kind":"value","value":"demo"} for ordinary values and {"kind":"secret","value":"TESTFORGE_SECRET_KEY"} to reference a server environment variable.', 'muted'),
      field('Variables by name (JSON)', variables), button('Save API variables', async () => {
        await api('/environments/' + environment.id + '/variables', 'PUT', JSON.parse(variables.value));
        await load();
        notify('Variables saved');
      }));
    main.append(panel(environment.name, editor(environment), settings));
  }
}
function environmentSelect() {
  return select(current().environments.map(item => [item.id, playground ? item.name : item.name + ' · ' + item.url]));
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

const stepTypes = ['navigate','availability','url','click','fill','select','wait','visible','text','invalid','consoleClean','networkClean'];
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
      if (['navigate','availability','url'].includes(kind.value)) options.append(field('Path', path));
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
  const instructions = button('Draft from instructions', () => {
    const title = input();
    const text = el('textarea');
    text.rows = 5;
    text.placeholder = 'Visit /products\nWait for testid "product-list"\nExpect no console errors';
    editor.replaceChildren(panel('Draft from instructions', field('Test name', title), field('One instruction per line', text),
      button('Create draft', async () => {
        const draft = await api<Scenario>(projectPath() + '/tests/from-instructions', 'POST', { name: title.value, instructions: text.value });
        await load();
        notify('Draft created for review: ' + draft.name);
      }, 'primary')));
  });
  main.append(panel('Test library', fields(field('Search tests', search), field('State', state),
    button('New test', () => editor.replaceChildren(builder()), 'primary'), instructions), content), editor);
  if (!playground && current().environments.length) {
    const environment = environmentSelect();
    const testName = input();
    const path = input('/');
    const permission = check('I authorize interactions and writes using synthetic data');
    const recordings = current().jobs.filter(job => job.kind === 'recording').slice(0, 8);
    main.append(panel('Record browser interactions', el('p', 'Opens Chromium on the TestForge host for up to two minutes. Finish the session to create a draft.', 'muted'),
      fields(field('Recording environment', environment), field('Recording name', testName), field('Starting path', path), permission.label,
        button('Start recording', async () => {
          await api(projectPath() + '/recordings', 'POST', { environment: environment.value, path: path.value, name: testName.value, authorizedActions: permission.control.checked });
          await load();
        })),
      ...recordings.map(job => {
        const session = row(el('span', job.options?.name || 'Recording'), badge(job.status));
        if (job.status === 'running') session.append(button('Finish and save draft', async () => {
          await api('/jobs/' + job.id + '/finish-recording', 'POST');
          await load();
        }, 'primary'));
        if (['running', 'queued'].includes(job.status)) session.append(cancel(job));
        if (job.draft) session.append(el('span', 'Draft saved to test library', 'muted'));
        if (job.error) session.append(el('span', job.error, 'muted'));
        return session;
      })));
  }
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
  const engines = ['chromium', 'firefox', 'webkit'].map(engine => ({ engine, ...check(engine, true) }));
  const timeout = input('15000', 'number');
  const exportLinks = new Map<string, HTMLAnchorElement>();
  const updateExports = () => {
    const selectedEngines = engines.filter(engine => engine.control.checked).map(engine => engine.engine).join(',');
    const seconds = timeout.valueAsNumber;
    for (const [key, anchor] of exportLinks) {
      anchor.hidden = !selectedEngines || seconds < 2000 || seconds > 60000 || !Number.isInteger(seconds);
      anchor.href = '/api/suites/' + key + '/export?' + new URLSearchParams({ engines: selectedEngines, timeout: timeout.value });
    }
  };
  engines.forEach(engine => { engine.control.onchange = updateExports; });
  timeout.oninput = updateExports;
  main.append(panel('Reusable suites', row(button('New suite', () => showEditor(), 'primary')),
    fields(field('Export timeout (ms)', timeout), ...engines.map(engine => engine.label)),
    table(['Suite', 'Tests', 'Actions'], current().suites.map(suite => [suite.name, String(suite.tests.length), row(
      button('Edit', () => showEditor(suite)),
      ...(suite.tests.length && suite.tests.every(key => current().tests.some(test => test.id === key && test.approved)) ? [
        (() => { const anchor = link('Export ZIP', ''); exportLinks.set(suite.id, anchor); return anchor; })()
      ] : [el('span', 'Approve all tests to export', 'muted')]),
      button('Delete', async () => { if (confirm('Delete this suite?')) { await api('/suites/' + suite.id, 'DELETE'); await load(); } })
    )]), 'No suites')), editor);
  updateExports();
}

function cancel(job: Job) {
  return button('Cancel', async () => { await api('/jobs/' + job.id + '/cancel', 'POST'); await load(); notify('Cancellation requested'); });
}
function apiStudio() {
  const workspace = panel('Collections', el('p', 'Loading collections…', 'muted'));
  main.append(workspace);
  void api<{ collections: Collection[]; results: ApiResult[] }>(projectPath() + '/api-studio').then(({ collections, results }) => {
    if (!workspace.isConnected) return;
    const editor = el('div');
    const history = el('div');
    const target = environmentSelect();
    const choice = select(collections.map(collection => [collection.id, collection.name]));
    const writes = check('Authorize writes for this run');
    const edit = (collection?: Collection) => {
      const title = input(collection?.name || '');
      const requests = jsonInput(collection?.requests || [{ name: 'Read fixture health', method: 'GET', path: '/api/health', headers: {}, query: {}, expect: { status: 200 } }]);
      editor.replaceChildren(panel(collection ? 'Edit collection' : 'New collection',
        fields(field('Collection name', title)),
        el('p', playground ? 'Use GET /api/health or GET /api/summary. Up to three requests per collection. Credentials and custom headers are disabled.' :
          'Each request accepts method, path, headers, query, body and expect. Use {{NAME}} for variables and expect.schema for a JSON response schema.', 'muted'),
        field('Requests (JSON)', requests),
        button('Save collection', async () => {
          await api(collection ? '/collections/' + collection.id : projectPath() + '/collections', collection ? 'PUT' : 'POST',
            { name: title.value, requests: JSON.parse(requests.value) });
          await load();
        }, 'primary')));
    };
    workspace.replaceChildren(el('h2', 'Collections'), row(button('New collection', () => edit(), 'primary')),
      table(['Collection', 'Requests', 'Actions'], collections.map(collection => [
        collection.name, String(collection.requests.length), row(button('Edit', () => edit(collection)), button('Delete', async () => {
          if (confirm('Delete this collection? Run history is retained.')) {
            await api('/collections/' + collection.id, 'DELETE');
            await load();
          }
        }))
      ]), 'No collections yet'), editor);
    if (collections.length && current().environments.length) {
      workspace.after(panel('Run API collection', fields(field('Environment', target), field('Collection', choice), ...(!playground ? [writes.label] : []),
        button('Queue API run', async () => {
          await api(projectPath() + '/api-runs', 'POST', { environment: target.value, collection: choice.value, allowWrites: writes.control.checked });
          await load();
        }, 'primary'))), history);
    } else workspace.after(history);
    history.append(panel('API run history', ...current().jobs.filter(job => job.kind === 'api').map(job => {
      const actions = row(badge(job.status));
      if (['queued','running'].includes(job.status)) actions.append(cancel(job));
      return panel(date(job.created), actions, table(['Request', 'HTTP', 'Result', 'Duration', 'Assertions'],
        results.filter(result => result.job === job.id).map(result => [
          result.method + ' ' + result.name, String(result.httpStatus ?? '—'), badge(result.status), result.duration + ' ms',
          result.error || result.checks.map(check => (check.passed ? '✓ ' : '✗ ') + check.name).join(' · ')
        ]), 'No responses recorded'));
    })));
  }).catch(error => { if (workspace.isConnected) workspace.replaceChildren(el('p', error.message)); });
}
function qualityStudio() {
  const environment = environmentSelect();
  const engine = select((playground ? ['chromium'] : ['chromium', 'firefox', 'webkit']).map(name => [name, name]));
  const kind = select([['visual', 'Visual comparison'], ['accessibility', 'Accessibility scan']]);
  const path = input(playground ? '/quality-example' : '/');
  const threshold = input('0.1', 'number');
  threshold.step = '0.1';
  const thresholdField = field('Maximum changed pixels (%)', threshold);
  kind.onchange = () => { thresholdField.hidden = kind.value !== 'visual'; };
  const launch = fields(field('Scan type', kind), field('Environment', environment), field('Path', path), field('Browser', engine), thresholdField,
    button('Queue scan', async () => {
      await api(projectPath() + '/quality/' + kind.value, 'POST', {
        environment: environment.value, engine: engine.value, path: path.value,
        ...(kind.value === 'visual' ? { maxDifference: threshold.valueAsNumber } : {})
      });
      await load();
    }, 'primary'));
  main.append(panel('Page checks', current().environments.length ? launch : el('p', 'Add an environment to scan a local page.', 'muted')));
  if (playground) {
    const variant = select([['baseline', 'Original'], ['changed', 'Intentional color change']], fixtureVariant);
    main.append(panel('Visual fixture version',
      el('p', 'Approve an Original capture of /quality-example, switch the version, then run another visual scan.', 'muted'),
      fields(field('Fixture version', variant), button('Set fixture version', async () => {
        const result = await api<{ variant: string }>('/playground/variant', 'POST', { variant: variant.value });
        fixtureVariant = result.variant;
        notify('Fixture version updated for your session.');
      }))));
  }
  const versions = panel('Approved baselines', el('p', 'Loading baseline history…', 'muted'));
  main.append(versions);
  void api<Array<{ version: number; path: string; engine: string; job: string; created: string }>>(projectPath() + '/baselines')
    .then(items => {
      if (versions.isConnected) versions.replaceChildren(el('h2', 'Approved baselines'),
        table(['Path', 'Browser', 'Version', 'Approved', 'Image'], items.map(item => [
          item.path, item.engine, String(item.version), date(item.created), link('Open snapshot', '/api/jobs/' + item.job + '/images/capture.png')
        ]), 'No approved baselines'));
    }).catch(() => { if (versions.isConnected) versions.replaceChildren(el('p', 'Baseline history unavailable')); });
  for (const job of current().jobs.filter(job => ['visual','accessibility'].includes(job.kind))) {
    const outcome = job.outcome;
    const toolbar = row(badge(outcome?.status || job.status), el('span', date(job.created), 'muted'));
    if (['running','queued'].includes(job.status)) toolbar.append(cancel(job));
    if (outcome) toolbar.append(link('Download report', '/api/jobs/' + job.id + '/quality-report'));
    const title = (job.kind === 'visual' ? 'Visual' : 'Accessibility') + ' · ' + job.options?.path + ' · ' + job.options?.engine;
    if (!outcome) {
      main.append(panel(title, toolbar, el('p', job.error || '', 'muted')));
      continue;
    }
    if (job.kind === 'visual') {
      const preview = el('details');
      preview.append(el('summary', 'Compare images'));
      const images = el('div', '', 'image-comparison');
      preview.append(images);
      preview.ontoggle = () => {
        if (!preview.open || images.childElementCount) return;
        const show = (title: string, id: string, file: string) => {
          const picture = el('img');
          picture.alt = title + ' for ' + (job.options?.path || 'page');
          picture.src = '/api/jobs/' + id + '/images/' + file;
          const figure = el('figure');
          figure.append(el('figcaption', title), picture);
          images.append(figure);
        };
        if (job.baseline) show('Baseline v' + job.baseline.version, job.baseline.job, 'capture.png');
        show('Current capture', job.id, 'capture.png');
        if (outcome.files?.includes('diff.png')) show('Highlighted changes', job.id, 'diff.png');
      };
      if (outcome.files?.includes('capture.png')) toolbar.append(button('Approve as baseline', async () => {
        if (!confirm('Approve this capture as a versioned baseline for this environment, path and browser?')) return;
        const baseline = await api<{ version: number }>('/jobs/' + job.id + '/baseline', 'POST');
        await load();
        notify('Baseline version ' + baseline.version + ' approved');
      }));
      const caption = outcome.difference !== undefined
        ? outcome.difference.toFixed(3) + '% changed · ' + outcome.maxDifference + '% allowed'
        : outcome.error || 'Capture ready for baseline review';
      main.append(panel(title, toolbar, el('p', caption, 'muted'), outcome.files?.includes('capture.png') ? preview : el('p', 'Capture removed by retention cleanup.', 'muted')));
    } else {
      main.append(panel(title, toolbar, el('p', outcome.count + ' violations · ' + outcome.manualReview + ' rules need manual review', 'muted'),
        table(['Severity', 'Rule', 'Affected elements', 'Remediation'], (outcome.violations || []).map(rule => [
          rule.impact || 'Unrated', rule.rule, String(rule.affected) + ' · ' + rule.nodes.map(node => node.target).join(' '), rule.help
        ]), 'No automated violations found')));
    }
  }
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
function insights() {
  type History = { trends: Array<{ name: string; engine: string; passed: number; failed: number; runs: number;
    inconsistent: boolean; regression: boolean; recent: Array<{ status: string; created: string }> }>;
    recurring: Array<{ signature: string; error: string; count: number; first: string; latest: string; cases: Result[] }> };
  const content = el('div');
  content.append(el('p', 'Loading execution history…', 'muted'));
  main.append(content);
  void api<History>(projectPath() + '/insights').then(({ trends, recurring }) => {
    if (!content.isConnected) return;
    content.replaceChildren(panel('Flaky Test Detective',
      el('p', 'Outcomes are compared for the same test revision, target, browser and execution settings.', 'muted'),
      table(['Test', 'Browser', 'Evidence', 'Failure frequency', 'Recent attempts'], trends.map(item => [
        item.name, item.engine, [item.inconsistent ? 'Mixed outcomes' : 'Consistent outcomes', ...(item.regression ? ['Latest attempt regressed'] : [])].join(' · '),
        `${item.failed}/${item.failed + item.passed} (${item.runs} runs)`,
        row(...item.recent.map(attempt => { const mark = badge(attempt.status); mark.title = date(attempt.created); return mark; }))
      ]), 'Run a test repeatedly to see comparable history')),
    panel('Recurring failures', table(['Signature', 'Failure', 'Occurrences', 'First seen', 'Latest', 'Evidence'], recurring.map(item => [
      item.signature, item.error, String(item.count), date(item.first), date(item.latest),
      row(...item.cases.map(item => link(item.engine, '/api/results/' + item.id + '/report')))
    ]), 'No recurring failure signatures')));
  }).catch(() => { if (content.isConnected) content.replaceChildren(el('p', 'Execution insights unavailable')); });
}
function investigation(result: Result) {
  const content = el('div');
  const controls = row(button('Investigate failure', async () => {
    const data = await api<{ observations: string[]; hypotheses: string[]; provider?: string }>('/results/' + result.id + '/investigation');
    const findings = el('div');
    findings.append(el('h3', 'Observations'), ...data.observations.map(item => el('p', item)),
      el('h3', 'Deterministic hypotheses'), ...data.hypotheses.map(item => el('p', item)));
    if (data.provider) {
      const model = el('p');
      findings.append(button('Request optional model analysis', async () => {
        if (!confirm('Send only browser, failure category, step type, timing, HTTP statuses and event counts to ' + data.provider + '?')) return;
        const resultData = await api<{ hypothesis: string }>('/results/' + result.id + '/investigation/model', 'POST', { consent: true });
        model.textContent = 'Model hypothesis · ' + resultData.hypothesis;
      }), model);
    }
    content.replaceChildren(findings);
  }));
  if (result.locatorSuggestion) {
    const suggestion = result.locatorSuggestion;
    controls.append(el('span', `Step ${suggestion.index + 1} · suggested ${suggestion.target.by} “${suggestion.target.value}”`, 'muted'),
      button('Apply locator as draft', async () => {
        if (!confirm('Replace this locator and reopen the saved test for review?')) return;
        await api('/results/' + result.id + '/approve-locator', 'POST', { approved: true });
        await load();
        notify('Locator updated. Review and approve the draft before running it.');
      }));
  }
  return row(controls, content);
}
function resultsTable(results: Result[]) {
  return table(['Test', 'Browser', 'Status', 'Duration', 'Evidence'], results.map(result => {
    const details = el('details');
    const timeline = el('div', '', 'timeline');
    const open = el('summary', 'View evidence');
    details.append(open, el('p', result.error || 'No error captured', 'muted'), row(
      link('Report', '/api/results/' + result.id + '/report'),
      ...(result.artifacts || []).map(file => link(file, '/api/results/' + result.id + '/artifacts/' + file))
    ), ...(result.status === 'failed' ? [investigation(result)] : []), timeline);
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
function browserBattle(results: Result[]) {
  const tests = new Map<string, Map<string, Result>>();
  const engines = ['chromium', 'firefox', 'webkit'];
  for (const result of results) {
    const byBrowser = tests.get(result.test) || new Map<string, Result>();
    const previous = byBrowser.get(result.engine);
    if (!previous || previous.attempt < result.attempt) byBrowser.set(result.engine, result);
    tests.set(result.test, byBrowser);
  }
  const comparisons = [...tests.values()].filter(test => test.size > 1);
  if (!comparisons.length) return el('div');
  const details = el('details');
  details.append(el('summary', 'Browser Battle'), table(['Test', ...engines, 'Comparison'], comparisons.map(test => {
    const results = [...test.values()];
    return [results[0].name, ...engines.map(engine => {
      const result = test.get(engine);
      return result ? row(badge(result.status), link('Report', '/api/results/' + result.id + '/report')) : '—';
    }), new Set(results.map(result => result.status + ':' + (result.category || ''))).size > 1 ? 'Different outcomes' : 'Same outcome'];
  }), 'Run the same test in multiple browsers'));
  return details;
}
function runs() {
  const { environments, tests, suites, jobs, results } = current();
  const environment = environmentSelect();
  const suite = select([['','Choose individual tests'], ...suites.map(item => [item.id, item.name] as [string,string])]);
  const chosen = selections(tests.filter(test => test.approved));
  const engines = (playground ? ['chromium'] : ['chromium','firefox','webkit']).map(engine => ({ engine, ...check(engine, true) }));
  const parallel = input('2', 'number');
  const timeout = input('15000', 'number');
  const video = check('Record video');
  const actions = check(playground ? 'Allow fixture interactions' : 'Allow interactions and write requests');
  const retry = check('Retry read-only failures once');
  suite.onchange = () => { chosen.list.hidden = Boolean(suite.value); };
  main.append(panel('Run approved tests', !environments.length ? el('p', 'Add an environment first.', 'muted') :
    fields(field('Environment', environment), field('Suite', suite), ...(!playground ? [field('Parallel cases', parallel), field('Case timeout (ms)', timeout)] : [])),
    chosen.list, row(...engines.map(item => item.label)), playground ? row(actions.label) : row(video.label, actions.label, retry.label),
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
    else if (!playground && jobResults.some(result => result.status === 'failed')) toolbar.append(button('Rerun failed', async () => {
      await api('/jobs/' + job.id + '/rerun', 'POST', { allowActions: actions.control.checked });
      await load();
    }));
    return panel(date(job.created), toolbar, browserBattle(jobResults), resultsTable(jobResults.filter(result =>
      (!status.value || result.status === status.value) && (result.name + ' ' + result.engine).toLowerCase().includes(search.value.toLowerCase()))));
  }));
  filtered(search, refresh);
  status.onchange = refresh;
  refresh();
  main.append(panel('Run history', fields(field('Search results', search), field('Status', status)), history));
}
function render() {
  nav.replaceChildren(...(data ? tabs.filter(item => !playground || item !== 'Environments').map(item => {
    const control = button(item, async () => {
      tab = item;
      if (!refreshWorkspace.hidden) await load();
      else { editing = false; render(); }
      main.focus();
    });
    if (item === tab) control.setAttribute('aria-current', 'page');
    return control;
  }) : []));
  if (!data) { newProject(); return; }
  main.replaceChildren(el('h1', tab === 'Overview' ? data.project.name : tab));
  ({ Overview: overview, Environments: environments, Discovery: discovery, Tests: tests, Suites: suites, Runs: runs,
    'API Studio': apiStudio, 'Visual & A11y': qualityStudio, Insights: insights })[tab]();
  if (data.jobs.some(job => ['queued','running'].includes(job.status))) {
    const live = el('div', '', 'timeline');
    live.id = 'live-events';
    live.setAttribute('aria-live', 'polite');
    main.append(panel('Live activity', playground ? el('p', 'Running against the bundled fixture. Results appear when the job finishes.', 'muted') : live));
  }
}
projectSelect.onchange = () => { selected = projectSelect.value; tab = 'Overview'; void load(); };
main.addEventListener('input', event => {
  const target = event.target;
  if (target instanceof HTMLInputElement && ['search', 'range'].includes(target.type)) return;
  editing = true;
});
refreshWorkspace.onclick = () => {
  if (!editing || confirm('Refresh results and discard unsaved changes on this page?')) void load();
};
document.querySelector<HTMLButtonElement>('#new-project')!.onclick = newProject;
document.querySelector<HTMLButtonElement>('#toggle')!.onclick = event => {
  const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
  sidebar.hidden = !sidebar.hidden;
  (event.currentTarget as HTMLButtonElement).setAttribute('aria-expanded', String(!sidebar.hidden));
};
function playgroundWelcome() {
  nav.replaceChildren();
  data = undefined;
  main.replaceChildren(el('h1', 'TestForge Live Playground'), panel('Try the bundled fixture',
    el('p', 'Discover fixture pages, generate tests, run Chromium, and inspect API, accessibility and visual results. Each workspace expires after 15 minutes.', 'muted'),
    button('Start playground session', async () => {
      await api('/playground/session', 'POST', {});
      await load();
    }, 'primary')));
  main.setAttribute('aria-busy', 'false');
}
async function initialize() {
  try {
    const response = await fetch('/api/playground');
    if (response.ok) {
      const status = await response.json() as { active: boolean; variant?: string };
      playground = true;
      fixtureVariant = status.variant || 'baseline';
      document.querySelector<HTMLElement>('#playground-banner')!.hidden = false;
      document.querySelector<HTMLButtonElement>('#new-project')!.hidden = true;
      document.querySelector<HTMLElement>('#workspace-label')!.textContent = 'Fixture workspace';
      projectSelect.disabled = true;
      if (!status.active) { playgroundWelcome(); return; }
    }
  } catch { /* The local workspace does not require a playground endpoint. */ }
  await load();
}
void initialize();
