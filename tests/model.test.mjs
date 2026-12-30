import test from 'node:test';
import assert from 'node:assert/strict';
import { definition, generate, localUrl } from '../src/model.mjs';
import { exportScript } from '../src/export.mjs';
import { draftFromInstructions } from '../src/instructions.mjs';

test('target validation requires a trusted loopback origin with an explicit port', () => {
  assert.equal(localUrl('http://127.0.0.1:3471/login').pathname, '/login');
  for (const input of ['not a URL','https://example.test','http://localhost:3471','http://127.0.0.1','http://127.0.0.1:3470','http://user:pass@127.0.0.1:3471','http://127.0.0.1:3471/?secret=1']) {
    assert.throws(() => localUrl(input));
  }
});

test('structured steps reject code, off-origin paths and out-of-range waits', () => {
  const base = { name: 'Scenario', origin: 'manual' };
  for (const step of [{ type: 'evaluate', code: 'return 1' }, { type: 'navigate', path: '//example.test' }, { type: 'wait', ms: 4000 }]) {
    assert.equal(definition.safeParse({ ...base, steps: [step] }).success, false);
  }
  assert.equal(definition.safeParse({ ...base, steps: [{ type: 'navigate', path: '/' }] }).success, true);
});

test('generator distinguishes observations and reviewable constraints', () => {
  const target = { by: 'label', value: 'Age' };
  const generated = generate([{ path: '/signup', status: 200, links: [{ path: '/unlabelled', target: null }], elements: [
    { visible: true, target, required: true, minimum: '18', inputType: 'number' }
  ] }]);
  assert(generated.some(test => test.origin === 'observed' && test.steps.some(step => step.type === 'visible')));
  const boundary = generated.find(test => test.name.startsWith('Lower boundary'));
  assert.equal(boundary.origin, 'inferred');
  assert.equal(boundary.steps[1].value, '17');
  assert.match(exportScript(boundary), /rangeUnderflow/);
});

test('instruction drafts accept the QA grammar and reject foreign paths or arbitrary code', () => {
  const draft = draftFromInstructions('Product smoke', 'Visit /products\nWait for testid "product-list"\nExpect URL /products\nExpect no console errors\nFill label "Name" with "demo"');
  assert.deepEqual(draft.steps.map(step => step.type), ['navigate', 'visible', 'url', 'consoleClean', 'fill']);
  assert.throws(() => draftFromInstructions('Invalid', 'Visit //example.test'));
  assert.throws(() => draftFromInstructions('Invalid', 'Execute document.cookie'));
});
