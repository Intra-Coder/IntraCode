import * as path from "node:path";
import ts from "typescript";

export interface WorkspacePackage {
  name: string;
  entry: string;
}

export const WORKSPACE_PACKAGES: WorkspacePackage[] = [
  { name: "@software-factory/access", entry: "packages/access/index.ts" },
  { name: "@software-factory/core", entry: "packages/core/index.ts" },
  { name: "@software-factory/store", entry: "packages/store/index.ts" },
  { name: "@software-factory/decisions", entry: "packages/decisions/index.ts" },
  { name: "@software-factory/github", entry: "packages/github/index.ts" },
  { name: "@software-factory/example", entry: "packages/example/index.ts" },
  { name: "@software-factory/browse", entry: "packages/browse/index.ts" },
  {
    name: "@software-factory/integrations",
    entry: "packages/integrations/index.ts",
  },
  {
    name: "@software-factory/tool-server",
    entry: "packages/tool-server/index.ts",
  },
  { name: "@software-factory/vault", entry: "packages/vault/index.ts" },
  { name: "@software-factory/vault/seal", entry: "packages/vault/seal.ts" },
  {
    name: "@software-factory/orchestrator",
    entry: "apps/orchestrator/src/index.ts",
  },
];

export interface ExportCandidate {
  packageName: string;
  packageEntry: string;
  kind: "type" | "value";
  /** Source declaration texts for type exports (interface / type alias). */
  declarations: string[];
  isClass: boolean;
}

export interface PublicExport {
  name: string;
  candidates: ExportCandidate[];
}

export interface ExportsIndex {
  byName: Map<string, PublicExport>;
  names: Set<string>;
}

export function loadRootCompilerOptions(repoRoot: string): ts.CompilerOptions {
  const configPath = path.join(repoRoot, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(
      ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"),
    );
  }
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    repoRoot,
    undefined,
    configPath,
  );
  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
        )
        .join("\n"),
    );
  }
  return parsed.options;
}

export function createDocCompilerOptions(repoRoot: string): ts.CompilerOptions {
  const base = loadRootCompilerOptions(repoRoot);
  const paths: Record<string, string[]> = {};
  for (const pkg of WORKSPACE_PACKAGES) {
    paths[pkg.name] = [pkg.entry];
  }
  return {
    ...base,
    noEmit: true,
    baseUrl: repoRoot,
    paths: { ...(base.paths ?? {}), ...paths },
    typeRoots: [path.join(repoRoot, "node_modules", "@types")],
    moduleDetection: ts.ModuleDetectionKind.Force,
  };
}

export function collectPublicExports(
  repoRoot: string,
  compilerOptions = createDocCompilerOptions(repoRoot),
): ExportsIndex {
  const rootNames = WORKSPACE_PACKAGES.map((pkg) =>
    path.join(repoRoot, pkg.entry),
  );
  const program = ts.createProgram(rootNames, compilerOptions);
  const checker = program.getTypeChecker();
  const byName = new Map<string, PublicExport>();

  for (const pkg of WORKSPACE_PACKAGES) {
    const sourceFile = program.getSourceFile(path.join(repoRoot, pkg.entry));
    if (!sourceFile) {
      throw new Error(`entry point not found: ${pkg.entry}`);
    }
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
    if (!moduleSymbol) {
      throw new Error(`entry point is not a module: ${pkg.entry}`);
    }
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const name = exported.getName();
      if (!name || name === "default") continue;
      let target = exported;
      while (target.flags & ts.SymbolFlags.Alias) {
        const next = checker.getAliasedSymbol(target);
        if (!next || next === target) break;
        target = next;
      }
      const isValue = (target.flags & ts.SymbolFlags.Value) !== 0;
      const declarations = (target.declarations ?? [])
        .filter(
          (declaration) =>
            ts.isInterfaceDeclaration(declaration) ||
            ts.isTypeAliasDeclaration(declaration) ||
            ts.isClassDeclaration(declaration) ||
            ts.isFunctionDeclaration(declaration) ||
            ts.isVariableDeclaration(declaration) ||
            ts.isEnumDeclaration(declaration),
        )
        .map((declaration) =>
          declaration.getText(declaration.getSourceFile()),
        );
      const isClass =
        (target.flags & ts.SymbolFlags.Class) !== 0 ||
        (target.declarations ?? []).some(ts.isClassDeclaration);
      const candidate: ExportCandidate = {
        packageName: pkg.name,
        packageEntry: pkg.entry,
        kind: isValue ? "value" : "type",
        declarations: isValue ? [] : declarations,
        isClass,
      };
      const existing = byName.get(name);
      if (existing) {
        if (
          !existing.candidates.some(
            (item) => item.packageName === pkg.name,
          )
        ) {
          existing.candidates.push(candidate);
        }
      } else {
        byName.set(name, { name, candidates: [candidate] });
      }
    }
  }

  return { byName, names: new Set(byName.keys()) };
}

export function tokenizeSignature(text: string): string[] {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    text,
  );
  const tokens: string[] = [];
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    tokens.push(scanner.getTokenText());
    token = scanner.scan();
  }
  let start = 0;
  while (
    start < tokens.length &&
    (tokens[start] === "export" || tokens[start] === "declare")
  ) {
    start++;
  }
  let end = tokens.length;
  while (end > start && tokens[end - 1] === ";") end--;
  return tokens.slice(start, end);
}

export function compareTokenSequences(
  actual: string[],
  expected: string[],
): { equal: boolean; firstDifference: number } {
  const length = Math.max(actual.length, expected.length);
  for (let i = 0; i < length; i++) {
    if (actual[i] !== expected[i]) {
      return { equal: false, firstDifference: i };
    }
  }
  return { equal: true, firstDifference: -1 };
}

export function typeSignatureMatches(
  blockContent: string,
  declarationTexts: string[],
): { matches: boolean; expected: string | null } {
  const blockTokens = tokenizeSignature(blockContent);
  for (const declarationText of declarationTexts) {
    const declarationTokens = tokenizeSignature(declarationText);
    if (compareTokenSequences(blockTokens, declarationTokens).equal) {
      return { matches: true, expected: declarationText };
    }
  }
  return {
    matches: false,
    expected: declarationTexts[0] ?? null,
  };
}

const BUILTIN_NAMES = new Set([
  "any",
  "unknown",
  "never",
  "void",
  "undefined",
  "null",
  "boolean",
  "number",
  "bigint",
  "string",
  "symbol",
  "object",
  "this",
  "true",
  "false",
  "Array",
  "ReadonlyArray",
  "Promise",
  "Record",
  "Partial",
  "Required",
  "Readonly",
  "Pick",
  "Omit",
  "Exclude",
  "Extract",
  "NonNullable",
  "ReturnType",
  "Parameters",
  "ConstructorParameters",
  "InstanceType",
  "ThisType",
  "Awaited",
  "Uppercase",
  "Lowercase",
  "Capitalize",
  "Uncapitalize",
  "Date",
  "RegExp",
  "Error",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Function",
  "Object",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Symbol",
  "JSON",
  "Math",
  "console",
]);

function collectBindingName(name: ts.BindingName, out: Set<string>) {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
  } else {
    for (const element of name.elements) {
      if (!ts.isOmittedExpression(element)) {
        collectBindingName(element.name, out);
      }
    }
  }
}

function collectDeclaredNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isModuleDeclaration(node)
    ) {
      if (node.name && ts.isIdentifier(node.name)) {
        names.add(node.name.text);
      }
    } else if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      collectBindingName(node.name, names);
    } else if (ts.isBindingElement(node)) {
      collectBindingName(node.name, names);
    } else if (ts.isTypeParameterDeclaration(node)) {
      names.add(node.name.text);
    } else if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause) {
        if (clause.name) names.add(clause.name.text);
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            names.add(clause.namedBindings.name.text);
          } else {
            for (const specifier of clause.namedBindings.elements) {
              names.add(specifier.name.text);
            }
          }
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(node) ||
      ts.isNamespaceImport(node)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function blockDeclaresClass(
  sourceFile: ts.SourceFile,
  exportName: string,
): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isClassDeclaration(node) &&
      node.name?.text === exportName
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function referencedIdentifiers(sourceFile: ts.SourceFile): string[] {
  const names = new Set<string>();
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    sourceFile.getFullText(),
  );
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token === ts.SyntaxKind.Identifier) {
      names.add(scanner.getTokenText());
    }
    token = scanner.scan();
  }
  return [...names];
}

export interface ValueWrapper {
  content: string;
  bodyStartLine: number;
  blockLineCount: number;
  importLines: string[];
  declaresClass: boolean;
}

function candidateForPackage(
  index: ExportsIndex,
  name: string,
  packageName: string,
): ExportCandidate | undefined {
  return index.byName
    .get(name)
    ?.candidates.find((candidate) => candidate.packageName === packageName);
}

export function buildValueWrappers(
  exportName: string,
  candidate: ExportCandidate,
  blockContent: string,
  index: ExportsIndex,
): ValueWrapper[] {
  const sourceFile = ts.createSourceFile(
    "__signature.ts",
    blockContent,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const declared = collectDeclaredNames(sourceFile);
  const referenced = referencedIdentifiers(sourceFile).filter(
    (name) =>
      !declared.has(name) &&
      !BUILTIN_NAMES.has(name) &&
      index.names.has(name),
  );
  const choices = referenced.map((name) => {
    const info = index.byName.get(name)!;
    if (
      info.candidates.some(
        (item) => item.packageName === candidate.packageName,
      )
    ) {
      return [candidate.packageName];
    }
    return info.candidates.map((item) => item.packageName);
  });
  // Keep variant count bounded; ambiguous names are rare in practice.
  const variantChoices: string[][] = [[]];
  for (const options of choices) {
    const current = variantChoices.splice(0, variantChoices.length);
    for (const base of current) {
      for (const option of options) {
        if (variantChoices.length >= 16) break;
        variantChoices.push([...base, option]);
      }
    }
  }
  const declaresClass = blockDeclaresClass(sourceFile, exportName);
  const blockLines = blockContent.split("\n");

  const wrappers: ValueWrapper[] = [];
  for (const chosenPackages of variantChoices) {
    const importsByPackage = new Map<
      string,
      { typeOnly: Set<string>; value: Set<string> }
    >();
    referenced.forEach((name, indexInBlock) => {
      const packageName = chosenPackages[indexInBlock];
      if (!packageName) return;
      const referencedCandidate = candidateForPackage(
        index,
        name,
        packageName,
      );
      const typeOnly = referencedCandidate?.kind === "type";
      let group = importsByPackage.get(packageName);
      if (!group) {
        group = { typeOnly: new Set(), value: new Set() };
        importsByPackage.set(packageName, group);
      }
      if (typeOnly) group.typeOnly.add(name);
      else group.value.add(name);
    });
    const importLines = [
      `import * as __Pkg from "${candidate.packageName}";`,
    ];
    const packageNames = [...importsByPackage.keys()].sort();
    for (const packageName of packageNames) {
      const group = importsByPackage.get(packageName)!;
      const typeNames = [...group.typeOnly].sort();
      const valueNames = [...group.value].sort();
      if (typeNames.length > 0) {
        importLines.push(
          `import type { ${typeNames.join(", ")} } from "${packageName}";`,
        );
      }
      if (valueNames.length > 0) {
        importLines.push(
          `import { ${valueNames.join(", ")} } from "${packageName}";`,
        );
      }
    }
    const footer = [
      "type __Eq<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;",
      `const __val: __Eq<typeof ${exportName}, typeof __Pkg.${exportName}> = true;`,
    ];
    if (declaresClass) {
      footer.push(
        `const __typ: __Eq<${exportName}, __Pkg.${exportName}> = true;`,
      );
    }
    const lines = [...importLines, ...blockLines, ...footer];
    wrappers.push({
      content: `${lines.join("\n")}\n`,
      bodyStartLine: importLines.length + 1,
      blockLineCount: blockLines.length,
      importLines,
      declaresClass,
    });
  }
  return wrappers;
}
