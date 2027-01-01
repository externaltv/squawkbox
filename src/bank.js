// A bank is a list of named patches: { name, code }. Shared by the web app and the command line tool.
import { decode } from './codec.js';

export const MAX_NAME = 80;

export function cleanName(raw, fallback = 'Untitled') {
  return (typeof raw === 'string' && raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim()) || fallback;
}

/** JSON string that is also safe inside a script, whatever the text. */
export const quote = text => JSON.stringify(String(text))
  .replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16))
  .replace(/<\//g, '<\\/');

/** A module that plays the sounds by name. Repeated names get a number: "Coin", "Coin 2". */
export function bankToModule(sounds, { vary = 0 } = {}) {
  const named = new Map();
  for (const { name, code } of sounds) {
    const base = cleanName(name);
    let key = base;
    for (let i = 2; named.has(key); i++) key = `${base} ${i}`;
    named.set(key, code);
  }
  const first = quote(named.keys().next().value ?? 'sound');
  // ["name"] keeps a sound called __proto__ an ordinary entry.
  return `// Squawkbox sounds. Keep this file next to squawkbox.min.js.
// play(${first}) or play(${first}, { volume: 0.6, rate: 1.1, vary: 0.2 })
import { squawk } from './squawkbox.min.js';

export const patches = Object.freeze({
${[...named].map(([name, code]) => `  [${quote(name)}]: ${quote(code)},\n`).join('')}});

export function play(name, options = {}) {
  if (!Object.hasOwn(patches, name)) throw new Error(\`Unknown sound: \${name}\`);
  return squawk(patches[name], ${vary > 0 ? `{ vary: ${Number(vary.toFixed(2))}, ...options }` : 'options'});
}
`;
}

export const bankToJson = sounds =>
  JSON.stringify({ version: 1, sounds: sounds.map(({ name, code }) => ({ name, code })) }, null, 2) + '\n';

/** Read a bank from text nobody has checked. Entries that are not valid patches are counted, not returned. */
export function bankFromJson(text, limit = Infinity) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  const list = Array.isArray(data) ? data : data?.sounds;
  if (!Array.isArray(list)) throw new Error('That file has no list of sounds.');
  const sounds = [];
  for (const entry of list) {
    if (sounds.length >= limit) break;
    try {
      const code = entry.code.trim();
      sounds.push({ name: cleanName(entry.name, `Sound ${sounds.length + 1}`), code, layers: decode(code).length });
    } catch { /* counted below */ }
  }
  return { sounds, skipped: list.length - sounds.length };
}
