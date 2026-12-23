/**
 * Checks the dependency tree without the network: every external version is
 * exact, the lockfile matches the manifests, each workspace declares what it
 * imports and uses what it declares, and no package has two versions declared.
 *
 *   bun tools/deps/check.ts          fail on a violation
 *   bun tools/deps/check.ts --tree   also print the resolved tree and duplicates
 *   bun tools/deps/check.ts --root DIRECTORY   check another checkout
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

type Dependencies = Record<string, string>;
interface Manifest {
  name: string;
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Dependencies;
  devDependencies?: Dependencies;
  peerDependencies?: Dependencies;
}
interface Lockfile {
  workspaces: Record<string, Manifest>;
  packages: Record<string, [string, ...unknown[]]>;
}

const EXACT = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;
const rootAt = process.argv.indexOf("--root");
const root =
  rootAt > 0 ? process.argv[rootAt + 1]! : join(import.meta.dir, "../..");
const problems: string[] = [];

const lock = Bun.JSONC.parse(
  await Bun.file(join(root, "bun.lock")).text(),
) as Lockfile;
const lockedVersion = (name: string): string | undefined =>
  lock.packages[name]?.[0].slice(name.length + 1);

const manifestPaths = [
  "package.json",
  ...[...new Bun.Glob("{packages,apps}/*/package.json").scanSync(root)].sort(),
];
const declaredVersions = new Map<string, Set<string>>();
const packageName = (specifier: string): string =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

for (const path of manifestPaths) {
  const manifest = (await Bun.file(join(root, path)).json()) as Manifest;
  const directory = dirname(path) === "." ? "" : dirname(path);
  const locked = lock.workspaces[directory];
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  const lockedAll = { ...locked?.dependencies, ...locked?.devDependencies };
  if (JSON.stringify(sorted(declared)) !== JSON.stringify(sorted(lockedAll)))
    problems.push(`${path}: bun.lock is out of date; run bun install`);

  for (const [name, version] of Object.entries(declared)) {
    if (version.startsWith("workspace:")) continue;
    if (!EXACT.test(version))
      problems.push(`${path}: ${name} "${version}" is not an exact version`);
    else if (lockedVersion(name) !== version)
      problems.push(
        `${path}: ${name} ${version} resolves to ${lockedVersion(name) ?? "nothing"}`,
      );
    declaredVersions.set(
      name,
      (declaredVersions.get(name) ?? new Set()).add(version),
    );
  }

  if (!directory) {
    if (!/^bun@\d+\.\d+\.\d+$/.test(manifest.packageManager ?? ""))
      problems.push(`${path}: packageManager must name an exact Bun version`);
    continue;
  }
  const imported = await externalImports(directory);
  for (const name of imported)
    if (name !== manifest.name && !declared[name])
      problems.push(`${path}: imports ${name} without declaring it`);
  for (const name of Object.keys(declared))
    if (!name.startsWith("@types/") && !imported.has(name))
      problems.push(`${path}: declares ${name} without importing it`);
}

for (const [name, versions] of declaredVersions)
  if (versions.size > 1)
    problems.push(`${name} is declared as ${[...versions].join(" and ")}`);

if (process.argv.includes("--tree")) printTree();
if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`deps:check failed: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log(
  `deps:check passed: ${manifestPaths.length} manifests, ${Object.keys(lock.packages).length} locked packages`,
);

function sorted(record: Dependencies): [string, string][] {
  return Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));
}

async function externalImports(directory: string): Promise<Set<string>> {
  const names = new Set<string>();
  const files = new Bun.Glob("**/*.{ts,tsx,css}").scanSync(
    join(root, directory),
  );
  for (const file of files) {
    if (/(^|\/)(node_modules|dist)\//.test(file)) continue;
    const source = await Bun.file(join(root, directory, file)).text();
    if (file.endsWith(".css")) {
      // The bundler resolves a file of a package, such as a font, by its name.
      for (const [, name] of source.matchAll(
        /(?:@import\s+|url\(\s*)["']?(@[\w.-]+\/[\w.-]+)\//g,
      ))
        names.add(name!);
      continue;
    }
    // Unlike the bundler's scan, this one also reports type-only imports.
    for (const { fileName } of ts.preProcessFile(source).importedFiles)
      if (!/^(\.|node:|bun(:|$))/.test(fileName))
        names.add(packageName(fileName));
  }
  return names;
}

function printTree(): void {
  const versions = new Map<string, Set<string>>();
  for (const [resolved] of Object.values(lock.packages)) {
    const at = resolved.lastIndexOf("@");
    const name = resolved.slice(0, at);
    versions.set(
      name,
      (versions.get(name) ?? new Set()).add(resolved.slice(at + 1)),
    );
  }
  for (const [name, found] of [...versions].sort()) {
    const installed = existsSync(join(root, "node_modules", name));
    console.log(
      `${name} ${[...found].sort().join(", ")}${found.size > 1 ? "  DUPLICATED" : ""}${installed ? "" : "  (transitive)"}`,
    );
  }
}
