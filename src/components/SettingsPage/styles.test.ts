// The settings page draws today's sections (rows, selects, key fields), whose
// styles live in Settings.scss. The page itself must load that stylesheet
// BEFORE SettingsPage.scss in the app's actual module graph: jsdom cannot see
// missing or inverted CSS cascade order, so both the direct imports and the
// entry-to-stylesheet DFS order are pinned here.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const ROOT = process.cwd();
const SRC = join(ROOT, 'src');
const source = readFileSync(join(SRC, 'components/SettingsPage/SettingsPage.tsx'), 'utf8');

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function resolveLocal(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (isFile(cand)) return cand;
  }
  return null;
}

function isRuntimeImportClause(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return true; // side-effect import: `import './foo.scss'`
  if (clause.isTypeOnly) return false;
  if (clause.name) return true;
  const bindings = clause.namedBindings;
  if (!bindings) return true;
  if (ts.isNamespaceImport(bindings)) return true;
  return bindings.elements.some((el) => !el.isTypeOnly);
}

/** Static runtime-import specifiers in source order (excluding type-only imports). */
function staticImports(file: string): string[] {
  if (!/\.[jt]sx?$/.test(file)) return [];
  const kind = file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && isRuntimeImportClause(stmt.importClause) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      out.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.exportClause;
      const runtimeExport = !clause || !ts.isNamedExports(clause) || clause.elements.some((el) => !el.isTypeOnly);
      if (runtimeExport) out.push(stmt.moduleSpecifier.text);
    }
  }
  return out;
}

/** Depth-first stylesheet load order matching ES module evaluation from `entry`. */
function stylesheetOrder(entry: string): Map<string, string[]> {
  const visited = new Set<string>();
  const order = new Map<string, string[]>();
  const visit = (file: string, chain: string[]) => {
    if (visited.has(file)) return;
    visited.add(file);
    const rel = relative(ROOT, file).split('\\').join('/');
    if (/\.(scss|css)$/.test(file)) {
      order.set(rel, chain);
      return;
    }
    for (const spec of staticImports(file)) {
      const target = resolveLocal(file, spec);
      if (target) visit(target, [...chain, relative(ROOT, target).split('\\').join('/')]);
    }
  };
  visit(entry, [relative(ROOT, entry).split('\\').join('/')]);
  return order;
}

describe('the settings page styles', () => {
  it('loads the shared settings stylesheet besides its own', () => {
    expect(source).toMatch(/^import '\.\.\/Settings\/Settings\.scss';$/m);
    expect(source).toMatch(/^import '\.\/SettingsPage\.scss';$/m);
  });

  it('loads Settings.scss before SettingsPage.scss in the app module graph', () => {
    const order = stylesheetOrder(join(SRC, 'App.tsx'));
    const sheets = [...order.keys()];
    const legacy = sheets.indexOf('src/components/Settings/Settings.scss');
    const page = sheets.indexOf('src/components/SettingsPage/SettingsPage.scss');
    expect(legacy).toBeGreaterThanOrEqual(0);
    expect(page).toBeGreaterThanOrEqual(0);
    expect(legacy, `SettingsPage.scss loaded first via: ${order.get('src/components/SettingsPage/SettingsPage.scss')?.join(' -> ')}`).toBeLessThan(page);
  });
});
