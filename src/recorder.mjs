import { step } from './model.mjs';

const captureTypes = new Set(['click', 'fill', 'select']);
const sensitive = /password|passwd|token|secret|credential|api[-_ ]?key|credit|card|email|phone|ssn|address/i;
export const recordFinished = 'recording-finished';

export async function attachRecorder(page, base, publish) {
  const steps = [];
  function append(input) {
    const parsed = step.safeParse(input);
    if (!parsed.success) return;
    const candidate = parsed.data;
    const previous = steps.at(-1);
    if (JSON.stringify(candidate) === JSON.stringify(previous)) return;
    if (candidate.type === 'fill' && previous?.type === 'fill' && JSON.stringify(candidate.target) === JSON.stringify(previous.target)) {
      steps[steps.length - 1] = candidate;
    } else {
      if (steps.length >= 30) return;
      steps.push(candidate);
      publish({ count: steps.length, type: candidate.type });
    }
  }
  const onNavigation = frame => {
    if (frame !== page.mainFrame()) return;
    const url = new URL(frame.url());
    if (url.origin === base.origin && !url.search && !url.hash && !url.pathname.startsWith('//')) {
      append({ type: 'navigate', path: url.pathname });
    }
  };
  page.on('framenavigated', onNavigation);
  await page.exposeBinding('__testforgeRecord', (source, input) => {
    if (source.frame !== page.mainFrame() || new URL(source.frame.url()).origin !== base.origin ||
        !input || !captureTypes.has(input.type) || (input.type !== 'click' && (typeof input.value !== 'string' || sensitive.test(input.target?.value || '')))) return;
    append(input);
  });
  await page.addInitScript(() => {
    const sensitive = /password|passwd|token|secret|credential|api[-_ ]?key|credit|card|email|phone|ssn|address/i;
    function label(node) {
      return (node.getAttribute('aria-label') || Array.from(node.labels || [], item => item.textContent).join(' ') || '').trim();
    }
    function locator(node) {
      const explicit = node.getAttribute('data-testid');
      if (explicit) return { by: 'testId', value: explicit };
      const name = label(node);
      if (name && /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)) return { by: 'label', value: name };
      const role = node.getAttribute('role') || ({ BUTTON: 'button', A: 'link' })[node.tagName];
      if (role) return { by: 'role', role, value: name || (node.textContent || '').trim() };
      if (node.id) return { by: 'id', value: node.id };
    }
    const send = input => { void window.__testforgeRecord(input).catch(() => {}); };
    document.addEventListener('click', event => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const node = event.target.closest('a[href],button,[role="button"]');
      const target = node && locator(node);
      if (target) send({ type: 'click', target });
    }, true);
    document.addEventListener('change', event => {
      const node = event.target;
      if (!event.isTrusted || !(node instanceof HTMLElement) || !['INPUT','TEXTAREA','SELECT'].includes(node.tagName)) return;
      if (node.tagName === 'INPUT' && !['text','number','search','url'].includes(node.type)) return;
      if ([node.name, node.id, node.autocomplete, label(node), node.getAttribute('data-testid')].some(value => sensitive.test(value || ''))) return;
      const target = locator(node);
      if (target && typeof node.value === 'string' && node.value.length <= 1000) send({
        type: node.tagName === 'SELECT' ? 'select' : 'fill', target, value: node.value
      });
    }, true);
  });
  return () => steps.slice();
}
