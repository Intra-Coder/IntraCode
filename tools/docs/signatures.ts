/**
 * Keeps the `ts signature` blocks of docs/reference equal to the code.
 *
 *   bun run docs:signatures                     rewrite the blocks docs:check refuses
 *   bun run docs:signatures add PAGE LEARN      append entries read from stdin,
 *                                               one `Name: description` per line
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { createDocCompilerOptions, WORKSPACE_PACKAGES } from "./lib/exports";

const ROOT = path.resolve(import.meta.dir, "../..");
const REFERENCE = path.join(ROOT, "docs/reference");
const BLOCK = (name: string) =>
  new RegExp(
    `(<a id="${name.replace(/\$/g, "\\$")}"></a>[^\\n]*\\n+\`\`\`ts signature\\n)[\\s\\S]*?(\\n\`\`\`)`,
  );

const program = ts.createProgram(
  WORKSPACE_PACKAGES.map((pkg) => path.join(ROOT, pkg.entry)),
  createDocCompilerOptions(ROOT),
);
const checker = program.getTypeChecker();

function signatureOf(name: string): string {
  for (const pkg of WORKSPACE_PACKAGES) {
    const file = program.getSourceFile(path.join(ROOT, pkg.entry))!;
    let symbol = checker
      .getExportsOfModule(checker.getSymbolAtLocation(file)!)
      .find((candidate) => candidate.getName() === name);
    if (!symbol) continue;
    if (symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol.declarations![0]!;
    if (ts.isFunctionDeclaration(declaration)) {
      // A declaration has no default values: the parameter is just optional.
      let text = declaration.getText();
      for (const parameter of declaration.parameters)
        if (parameter.initializer) {
          const name = parameter.name.getText();
          text = text.replace(
            parameter.getText(),
            `${name}?: ${parameter.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(parameter))}`,
          );
        }
      const end = declaration.body
        ? text.length - declaration.body.getText().length
        : text.length;
      const head = text
        .slice(0, end)
        .trim()
        .replace(/^export (?:async )?function/, "export declare function");
      if (declaration.type) return `${head};`;
      const returned = checker.getReturnTypeOfSignature(
        checker.getSignatureFromDeclaration(declaration)!,
      );
      return `${head}: ${checker.typeToString(returned, declaration, ts.TypeFormatFlags.NoTruncation)};`;
    }
    if (ts.isVariableDeclaration(declaration)) {
      const type = checker.typeToString(
        checker.getTypeOfSymbolAtLocation(symbol, declaration),
        declaration,
        ts.TypeFormatFlags.NoTruncation,
      );
      return `export declare const ${name}: ${type};`;
    }
    return declaration.getText();
  }
  throw new Error(`no public export named ${name}`);
}

const [action, page, learn] = process.argv.slice(2);
if (action === "add") {
  if (!page || !learn) throw new Error("usage: add PAGE LEARN < entries");
  const file = path.resolve(ROOT, page);
  let text = existsSync(file) ? `${readFileSync(file, "utf8").trimEnd()}\n` : "";
  for (const line of (await Bun.stdin.text()).split("\n")) {
    const [, name, description] = /^(\w+): (.+)$/.exec(line.trim()) ?? [];
    if (!name) continue;
    text += `\n## <a id="${name}"></a>${name}\n\n\`\`\`ts signature\n${signatureOf(name)}\n\`\`\`\n\n${description}\n\n**Learn:** ${learn}\n`;
  }
  writeFileSync(file, text);
} else {
  const check = Bun.spawnSync(
    [process.execPath, path.join(import.meta.dir, "check.ts")],
    { cwd: ROOT },
  );
  const output = `${check.stdout}${check.stderr}`;
  const stale = new Set(
    [
      ...output.matchAll(/signature for public export "(\w+)" does not match/g),
    ].map(([, name]) => name!),
  );
  for (const entry of readdirSync(REFERENCE, { recursive: true })) {
    const file = path.join(REFERENCE, String(entry));
    if (!file.endsWith(".md")) continue;
    const before = readFileSync(file, "utf8");
    let after = before;
    for (const name of stale)
      after = after.replace(
        BLOCK(name),
        (_, open: string, close: string) => open + signatureOf(name) + close,
      );
    if (after !== before) writeFileSync(file, after);
  }
  console.log(`docs:signatures: rewrote ${stale.size} signature(s)`);
}
