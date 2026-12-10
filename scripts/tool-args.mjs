/*
 * #296: a session keeps the Board tool list it loaded, and its MCP helper process, until the owner reconnects it (/mcp).
 * After an install its client can send a new object field as a JSON string ("{\"text\":…}") and a number as "1".
 * coerceToolArgs reads the arguments against the CURRENT JSON schema of the tool and repairs only these cases:
 * - a string becomes an object or array when the schema at that path expects one, does not allow a string, and
 *   JSON.parse gives that type;
 * - a string becomes an integer, number or boolean when the schema expects one, does not allow a string, and the string
 *   is a clean literal ("1", "-2", "0.5", "true").
 * A field whose schema allows a string, or says nothing, is never changed. Anything else stays as sent, so the
 * validator refuses it with its usual error. The function is pure and idempotent.
 */

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const ANY = Symbol('any');

/** The alternatives of a schema node: its oneOf/anyOf variants, each with the node's own keys (type, properties). */
function alternatives(schema) {
  if (!isRecord(schema)) return [];
  const variants = [...(Array.isArray(schema.oneOf) ? schema.oneOf : []), ...(Array.isArray(schema.anyOf) ? schema.anyOf : [])];
  if (!variants.length) return [schema];
  const { oneOf: _oneOf, anyOf: _anyOf, ...own } = schema;
  return variants.flatMap(variant => {
    if (!isRecord(variant)) return [];
    const merged = { ...own, ...variant };
    if (own.properties || variant.properties) merged.properties = { ...own.properties, ...variant.properties };
    return alternatives(merged);
  });
}

const jsonType = value => value === null ? 'null' : Array.isArray(value) ? 'array'
  : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;

/** The JSON types one alternative accepts, or null when it does not say (then anything, a string included, is allowed). */
function types(schema) {
  if (typeof schema.type === 'string') return new Set([schema.type]);
  if (Array.isArray(schema.type)) return new Set(schema.type);
  if ('const' in schema) return new Set([jsonType(schema.const)]);
  if (Array.isArray(schema.enum)) return new Set(schema.enum.map(jsonType));
  if (schema.properties || isRecord(schema.additionalProperties)) return new Set(['object']);
  if (schema.items) return new Set(['array']);
  return null;
}

function fromString(value, accepted) {
  if (accepted.has('object') || accepted.has('array')) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { parsed = undefined; }
    if (accepted.has('object') && isRecord(parsed) || accepted.has('array') && Array.isArray(parsed)) return { parsed };
  }
  if (accepted.has('integer') && INTEGER.test(value) && Number.isSafeInteger(Number(value))) return { parsed: Number(value) };
  if (accepted.has('number') && NUMBER.test(value) && Number.isFinite(Number(value))) return { parsed: Number(value) };
  if (accepted.has('boolean') && (value === 'true' || value === 'false')) return { parsed: value === 'true' };
  return null;
}

/** Coerce one value against one schema node. */
export function coerceArgs(schema, value) {
  const alts = alternatives(schema);
  if (!alts.length) return value;
  const accepted = new Set();
  for (const alt of alts) {
    const own = types(alt);
    if (!own) return value;
    for (const type of own) accepted.add(type);
  }
  if (typeof value === 'string') {
    if (accepted.has('string')) return value;
    const repaired = fromString(value, accepted);
    // A parsed object or array is read again, so its own fields get the same repair.
    return repaired ? (typeof repaired.parsed === 'object' ? coerceArgs(schema, repaired.parsed) : repaired.parsed) : value;
  }
  if (Array.isArray(value)) {
    const items = alts.filter(alt => types(alt).has('array')).map(alt => alt.items);
    if (!items.length || items.some(item => !isRecord(item))) return value;
    return value.map(item => coerceArgs({ anyOf: items }, item));
  }
  if (!isRecord(value)) return value;
  // A variant keyed by a constant (action: 'plan') applies only when the value carries that constant.
  const variants = alts.filter(alt => types(alt).has('object') && Object.entries(alt.properties ?? {})
    .every(([key, property]) => !(isRecord(property) && 'const' in property) || !(key in value) || value[key] === property.const));
  if (!variants.length) return value;
  const out = {};
  for (const [key, field] of Object.entries(value)) {
    const defs = variants.flatMap(alt => alt.properties && key in alt.properties ? [alt.properties[key]]
      : isRecord(alt.additionalProperties) ? [alt.additionalProperties] : alt.additionalProperties === false ? [] : [ANY]);
    out[key] = !defs.length || defs.includes(ANY) || defs.some(def => !isRecord(def)) ? field : coerceArgs({ anyOf: defs }, field);
  }
  return out;
}
