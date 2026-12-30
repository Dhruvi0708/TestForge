import { modelConfig, modelEvidence, modelInvestigation } from '../src/investigator.mjs';

const config = modelConfig();
if (!config) throw new Error('Set the model adapter environment variables first');
const evidence = modelEvidence({ engine: 'chromium', category: 'network', duration: 120, failedStep: { type: 'navigate' } },
  [{ type: 'network', payload: { status: 503 } }]);
const start = performance.now();
const result = await modelInvestigation(config, evidence);
console.log(JSON.stringify({ provider: result.source, model: config.model, responseCharacters: result.hypothesis.length,
  elapsedMs: Math.round(performance.now() - start) }));
