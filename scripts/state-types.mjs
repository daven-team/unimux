// The saved state as src/shared types it: every place of `AppState` (src/shared/types.ts and the files it imports) as a tree
// a script can walk next to a real state.json. scripts/state-rewrite.mjs reads its rules against it, so a new field of the
// state shows up there instead of being forgotten.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'rolldown/parseAst';

const SHARED = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'shared');

/**
 * @typedef {{ leaf?: 'string' | 'enum' | 'number' | 'boolean' | 'unknown', fields?: Record<string, StateType>, items?: StateType,
 *   values?: StateType }} StateType   `fields` of an object, `items` of a list, `values` of a map with free keys
 */

/** One file's types, constants and imports by name. */
function readModule(file) {
  const out = { types: new Map(), consts: new Map(), imports: new Map() };
  for (const node of parseAst(readFileSync(file, 'utf8'), { lang: 'ts' }).body) {
    if (node.type === 'ImportDeclaration' && node.source.value.startsWith('.')) {
      for (const s of node.specifiers) if (s.imported) out.imports.set(s.local.name, { name: s.imported.name, file: join(dirname(file), `${node.source.value}.ts`) });
    }
    const declared = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (declared?.type === 'TSInterfaceDeclaration' || declared?.type === 'TSTypeAliasDeclaration') out.types.set(declared.id.name, declared);
    if (declared?.type === 'VariableDeclaration') for (const d of declared.declarations) if (d.id.type === 'Identifier') out.consts.set(d.id.name, d);
  }
  return out;
}

/** Two alternatives of one place (a union): their fields and values together; a free string wins over fixed ones. */
function joined(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = {};
  const leaf = [a.leaf, b.leaf].filter(Boolean);
  if (leaf.length) out.leaf = ['unknown', 'string', 'enum', 'number', 'boolean'].find((kind) => leaf.includes(kind));
  for (const key of ['items', 'values']) if (a[key] || b[key]) out[key] = joined(a[key], b[key]);
  if (a.fields || b.fields) {
    out.fields = { ...a.fields };
    for (const [key, type] of Object.entries(b.fields ?? {})) out.fields[key] = joined(out.fields[key], type);
  }
  return out;
}

/** The type `name` of `src/shared/<file>`, every reference followed. Throws on a construct it does not know. @returns {StateType} */
export function stateType(name = 'AppState', file = 'types.ts', shared = SHARED) {
  const modules = new Map();
  const moduleOf = (path) => {
    if (!modules.has(path)) modules.set(path, readModule(path));
    return modules.get(path);
  };
  /** Where `id` is declared, seen from `path`. */
  const declaration = (id, path, kind) => {
    const mod = moduleOf(path);
    if (mod[kind].has(id)) return { node: mod[kind].get(id), path };
    const from = mod.imports.get(id);
    if (!from) throw new Error(`${path}: ${id} is not declared or imported there`);
    return declaration(from.name, from.file, kind);
  };
  const stringsOf = (node) => (node.type === 'TSLiteralType' ? [node.literal.value] : node.type === 'TSUnionType' ? node.types.flatMap(stringsOf) : null);
  /** The fixed keys of a `Record` or `Pick`, null for free ones. */
  const keysOf = (node, path) => {
    if (node.type === 'TSTypeReference') {
      const found = declaration(node.typeName.name, path, 'types');
      return keysOf(found.node.typeAnnotation, found.path);
    }
    const literal = ['TSLiteralType', 'TSUnionType'].includes(node.type) ? stringsOf(node) : null;
    return literal?.every((key) => typeof key === 'string') ? literal : null;
  };
  const members = (nodes, path, open) => {
    const out = { fields: {} };
    for (const m of nodes) {
      if (m.type === 'TSIndexSignature') { out.values = walk(m.typeAnnotation.typeAnnotation, path, open); continue; }
      if (m.type !== 'TSPropertySignature') throw new Error(`${path}: ${m.type} in the saved state`);
      out.fields[m.key.name ?? m.key.value] = walk(m.typeAnnotation.typeAnnotation, path, open);
    }
    return out;
  };
  const reference = (node, path, open) => {
    const id = node.typeName.name;
    const args = node.typeArguments?.params ?? [];
    if (id === 'Array' || id === 'ReadonlyArray') return { items: walk(args[0], path, open) };
    if (id === 'Partial' || id === 'Readonly' || id === 'Required') return walk(args[0], path, open);
    if (id === 'Record') {
      const keys = keysOf(args[0], path);
      const value = walk(args[1], path, open);
      return keys ? { fields: Object.fromEntries(keys.map((key) => [key, value])) } : { values: value };
    }
    const found = declaration(id, path, 'types');
    const at = `${found.path}#${id}`;
    if (open.includes(at)) throw new Error(`${at} contains itself`);
    const next = [...open, at];
    if (found.node.type === 'TSTypeAliasDeclaration') return walk(found.node.typeAnnotation, found.path, next);
    const own = members(found.node.body.body, found.path, next);
    return (found.node.extends ?? []).reduce((all, base) => joined(all, reference({ typeName: base.expression, typeArguments: base.typeArguments }, found.path, next)), own);
  };
  const walk = (node, path, open) => {
    switch (node.type) {
      case 'TSStringKeyword': case 'TSTemplateLiteralType': return { leaf: 'string' };
      case 'TSNumberKeyword': return { leaf: 'number' };
      case 'TSBooleanKeyword': return { leaf: 'boolean' };
      case 'TSUnknownKeyword': return { leaf: 'unknown' };
      case 'TSNullKeyword': case 'TSUndefinedKeyword': return null;
      case 'TSLiteralType': {
        if (node.literal.type === 'TemplateLiteral') return { leaf: 'string' };
        const kind = typeof node.literal.value;
        return { leaf: kind === 'string' ? 'enum' : kind };
      }
      case 'TSParenthesizedType': case 'TSTypeOperator': return walk(node.typeAnnotation, path, open);
      case 'TSArrayType': return { items: walk(node.elementType, path, open) };
      case 'TSUnionType': case 'TSIntersectionType': return node.types.map((t) => walk(t, path, open)).reduce(joined, null);
      case 'TSTypeLiteral': return members(node.members, path, open);
      case 'TSTypeReference': return reference(node, path, open);
      // `(typeof NAMES)[number]`: one of a constant list of names.
      case 'TSIndexedAccessType': return { leaf: 'enum' };
      default: throw new Error(`${path}: ${node.type} in the saved state is not known to scripts/state-types.mjs`);
    }
  };
  return reference({ typeName: { name } }, join(shared, file), []);
}

/** Every value of a type by its path: `projects[].tabs[].cells[].dir`, `sftp.remotePaths{}`. @returns {[string, string][]} */
export function leavesOf(type, path = '') {
  const out = [];
  if (type.leaf) out.push([path, type.leaf]);
  for (const [key, field] of Object.entries(type.fields ?? {})) if (field) out.push(...leavesOf(field, path ? `${path}.${key}` : key));
  if (type.items) out.push(...leavesOf(type.items, `${path}[]`));
  if (type.values) out.push(...leavesOf(type.values, `${path}{}`));
  return out;
}
