// No frontend execution, fixtures, or network: inspect the schema AST and compiled types.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from '../../server/node_modules/typescript/lib/typescript.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const schemaPath = `${root}web/src/lib/config-schema.ts`;
const contractPath = `${root}server/src/contract/config.ts`;
const ast = ts.createSourceFile(schemaPath, fs.readFileSync(schemaPath, 'utf8'), ts.ScriptTarget.Latest, true);
function entries(name) {
  const statement = ast.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(ast) === name));
  const declaration = statement?.declarationList.declarations.find(d => d.name.getText(ast) === name);
  if (!declaration || !ts.isArrayLiteralExpression(declaration.initializer)) throw new Error(`Missing ${name} array`);
  return declaration.initializer.elements.map(item => {
    const result = {};
    for (const property of item.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const key = property.name.text;
      const value = property.initializer;
      if (ts.isStringLiteral(value)) result[key] = value.text;
      if (ts.isArrayLiteralExpression(value)) result[key] = value.elements.map(x => x.text);
    }
    return result;
  });
}
const program = ts.createProgram([contractPath], { strict: true, noEmit: true, target: ts.ScriptTarget.ESNext });
const checker = program.getTypeChecker();
const source = program.getSourceFile(contractPath);
const failures = [];
function declaredType(name) {
  const declaration = source.statements.find(s => s.name?.text === name);
  if (!declaration) throw new Error(`Missing contract ${name}`);
  return checker.getTypeAtLocation(declaration);
}
const config = entries('CONFIG');
const observables = entries('OBSERVABILITY');
function compare(expected, actual, label) {
  const keys = expected.map(x => x.key);
  if (new Set(keys).size !== keys.length) failures.push(`${label}: duplicate schema keys`);
  for (const key of keys) if (!actual.includes(key)) failures.push(`${label}: missing type ${key}`);
  for (const key of actual) if (!keys.includes(key)) failures.push(`${label}: extra type ${key}`);
}
const flat = declaredType('ConfigValues');
compare(config, checker.getPropertiesOfType(flat).map(x => x.name), 'ConfigValues');
compare(observables, checker.getPropertiesOfType(declaredType('ObservableValues')).map(x => x.name), 'ObservableValues');
const leaves = new Map();
const known = new Set(config.map(x => x.key));
function walk(type, prefix='') {
  for (const symbol of checker.getPropertiesOfType(type)) {
    let key = prefix + symbol.name;
    const child = checker.getTypeOfSymbolAtLocation(symbol, source);
    if (known.has(key)) { leaves.set(key, child); continue; }
    if (checker.isArrayType(child)) walk(checker.getTypeArguments(child)[0], key + '[].');
    else if (child.flags & ts.TypeFlags.Object) walk(child, key + '.');
    else leaves.set(key, child);
  }
}
walk(declaredType('ConfigTree'));
compare(config, [...leaves.keys()], 'ConfigTree');
for (const item of config) {
  const property = checker.getPropertyOfType(flat, item.key);
  if (!property) continue;
  const type = checker.getTypeOfSymbolAtLocation(property, source);
  const treeType = leaves.get(item.key);
  if (treeType && !(checker.isTypeAssignableTo(type, treeType) && checker.isTypeAssignableTo(treeType, type))) failures.push(`Tree value differs: ${item.key}`);
  // Also catch wrong primitive/list/enum declarations, not just key presence.
  const declaration = property.valueDeclaration;
  const actual = declaration.type.getText(source).replace(/\s+/g, '');
  let expected = { int: 'number', bool: 'boolean', list: 'string[]' }[item.type] || 'string';
  if (item.enum) expected = item.type === 'list' ? `(${item.enum.map(JSON.stringify).join('|')})[]` : item.enum.map(JSON.stringify).join('|');
  if (actual !== expected) failures.push(`Schema value differs: ${item.key}: ${actual} != ${expected}`);
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Config parity: ${config.length}/${config.length} keys; tree ${leaves.size}; observables ${observables.length}/${observables.length}; mismatches = 0`);
}
