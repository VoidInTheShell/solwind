import { readFileSync } from 'node:fs';

export type JsonObject = Record<string, any>;
export const openapi: JsonObject = JSON.parse(readFileSync(new URL('./upstream-v3.2.1/openapi.json', import.meta.url), 'utf8'));

/** The subset used by the vendored HTTP schemas; no network resolution. */
export function validate(value: unknown, schema: any, document = openapi, path = '$'): string[] {
  if (schema === true) return [];
  if (schema === false) return [`${path}: forbidden value`];
  if (schema.$ref) {
    const target = schema.$ref.split('/').slice(1).reduce((v: any, k: string) => v[k.replaceAll('~1', '/').replaceAll('~0', '~')], document);
    if (!target) throw new Error(`Unresolved schema: ${schema.$ref}`);
    return validate(value, target, document, path);
  }
  const errors: string[] = [];
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (!schema[key]) continue;
    const matches = schema[key].filter((s: any) => validate(value, s, document, path).length === 0).length;
    if ((key === 'anyOf' && !matches) || (key === 'oneOf' && matches !== 1) || (key === 'allOf' && matches !== schema[key].length)) errors.push(`${path}: ${key} mismatch`);
  }
  if ('const' in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errors.push(`${path}: const mismatch`);
  if (schema.enum && !schema.enum.some((v: any) => JSON.stringify(v) === JSON.stringify(value))) errors.push(`${path}: enum mismatch`);
  const types = schema.type ? [schema.type].flat() : [];
  const isType = (t: string) => t === 'null' ? value === null : t === 'array' ? Array.isArray(value) : t === 'integer' ? typeof value === 'number' && Number.isInteger(value) : t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : typeof value === t;
  if (types.length && !types.some(isType)) return [...errors, `${path}: expected ${types.join('|')}`];
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as JsonObject;
    for (const k of schema.required ?? []) if (!(k in obj)) errors.push(`${path}.${k}: required`);
    for (const [k, v] of Object.entries(obj)) {
      if (schema.properties?.[k]) errors.push(...validate(v, schema.properties[k], document, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k}: unknown field`);
      else if (typeof schema.additionalProperties === 'object') errors.push(...validate(v, schema.additionalProperties, document, `${path}.${k}`));
    }
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      const itemSchema = schema.prefixItems?.[i] ?? schema.items;
      if (itemSchema !== undefined) errors.push(...validate(v, itemSchema, document, `${path}[${i}]`));
    });
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: minItems`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: maxItems`);
    if (schema.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length) errors.push(`${path}: uniqueItems`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: maximum`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(`${path}: minLength`);
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) errors.push(`${path}: maxLength`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: pattern`);
  }
  return errors;
}
