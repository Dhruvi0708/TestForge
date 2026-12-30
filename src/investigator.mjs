import { localUrl, browsers } from './model.mjs';

const categories = ['assertion', 'network', 'console', 'timeout', 'execution'];
const actions = ['navigate', 'availability', 'click', 'fill', 'select', 'wait', 'visible', 'text', 'invalid', 'consoleClean', 'networkClean'];

export function modelEvidence(result, events) {
  return {
    browser: browsers.includes(result.engine) ? result.engine : 'unknown',
    category: categories.includes(result.category) ? result.category : 'unknown',
    durationMs: Number.isFinite(result.duration) ? result.duration : 0,
    step: actions.includes(result.failedStep?.type) ? result.failedStep.type : 'unknown',
    httpStatuses: events.filter(event => event.type === 'network' && Number.isInteger(event.payload.status))
      .slice(0, 30).map(event => event.payload.status).filter(status => status >= 100 && status <= 599),
    consoleEvents: events.filter(event => event.type === 'console').length,
    networkEvents: events.filter(event => event.type === 'network').length
  };
}

export function modelConfig(env = process.env) {
  const provider = env.TESTFORGE_AI_PROVIDER;
  const model = env.TESTFORGE_AI_MODEL;
  if (!['ollama', 'openai-compatible'].includes(provider) || !model || model.length > 120) return;
  try {
    const endpoint = provider === 'ollama' ? localUrl(env.TESTFORGE_AI_URL || 'http://127.0.0.1:11434/api/chat') : new URL(env.TESTFORGE_AI_URL);
    if (provider === 'openai-compatible' && endpoint.protocol === 'http:') localUrl(endpoint.href);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        (provider === 'openai-compatible' && (!['http:', 'https:'].includes(endpoint.protocol) || !env.TESTFORGE_AI_KEY))) return;
    return { provider, endpoint, model, key: provider === 'openai-compatible' ? env.TESTFORGE_AI_KEY : undefined };
  } catch {
    return;
  }
}

let active = false;
export async function modelInvestigation(config, evidence, { signal, timeoutMs = 15000, transport = fetch } = {}) {
  if (active) throw new Error('A model investigation is already running');
  active = true;
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await transport(config.endpoint, {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', ...(config.key ? { Authorization: 'Bearer ' + config.key } : {}) },
      body: JSON.stringify({
        model: config.model, stream: false,
        ...(config.provider === 'ollama' ? { options: { num_predict: 240 } } : { max_tokens: 240 }),
        messages: [
          { role: 'system', content: 'Investigate a browser QA failure. Offer brief hypotheses and verification steps. Do not present possible causes as observations.' },
          { role: 'user', content: JSON.stringify(evidence) }
        ]
      })
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Provider returned an error');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 64 * 1024) throw new Error('Provider response exceeded limit');
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const text = config.provider === 'ollama' ? data.message?.content : data.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('Provider did not return text');
    return { source: config.provider, hypothesis: text.trim().slice(0, 1600) };
  } finally {
    active = false;
  }
}
