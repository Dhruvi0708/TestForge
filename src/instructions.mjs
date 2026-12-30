import { definition } from './model.mjs';

const quoted = '"(?:[^"\\\\]|\\\\.)*"';
const reference = `(button|link|textbox|checkbox|combobox|label|testid|id)\\s+(${quoted})`;
const target = (kind, value) => {
  const text = JSON.parse(value);
  switch (kind.toLowerCase()) {
    case 'label': return { by: 'label', value: text };
    case 'testid': return { by: 'testId', value: text };
    case 'id': return { by: 'id', value: text };
    default: return { by: 'role', role: kind.toLowerCase(), value: text };
  }
};

export function draftFromInstructions(name, instructions) {
  const lines = instructions.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 30) throw new Error('Use 1–30 instructions, one per line');
  const steps = lines.map((line, index) => {
    const nav = /^(visit|open|expect url)\s+(\/\S*)$/i.exec(line);
    if (nav) return { type: nav[1].toLowerCase() === 'expect url' ? 'url' : 'navigate', path: nav[2] };
    const check = /^(expect no console errors|expect no network errors)$/i.exec(line);
    if (check) return { type: check[1].toLowerCase().includes('console') ? 'consoleClean' : 'networkClean' };
    const simple = new RegExp(`^(click|expect visible|wait for) ${reference}$`, 'i').exec(line);
    if (simple) return { type: simple[1].toLowerCase() === 'click' ? 'click' : 'visible', target: target(simple[2], simple[3]) };
    const values = new RegExp(`^(fill|select|expect text) ${reference} (?:with|contains) (${quoted})$`, 'i').exec(line);
    if (values) {
      const type = values[1].toLowerCase();
      return { type: type === 'expect text' ? 'text' : type, target: target(values[2], values[3]), value: JSON.parse(values[4]) };
    }
    throw new Error(`Unsupported instruction on line ${index + 1}`);
  });
  return definition.parse({ name, origin: 'inferred', steps });
}
