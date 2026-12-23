---
name: plop-package
description: Scaffold a deep-module package under packages/ with the repo's Plop generator, or update plopfile.js and plop-templates/ when the package shape changes.
metadata:
  version: "1.0.0"
---

# Plop Package

`plopfile.js` defines the `package` generator; its templates live in `plop-templates/package/`. A generated package follows the deep-module shape in [packages/README.md](../../../packages/README.md): root entry points are public, `lib/` is private implementation, and `tests/` imports only entry points.

## Scaffold a package

Run from the repo root with a kebab-case package name:

```sh
bun run plop package <kebab-name>
```

The generator validates the name, refuses an existing `packages/<name>/`, and creates `package.json`, `index.ts`, `lib/impl.ts`, and `tests/<name>.test.ts`.

Replace the placeholder `run<Name>` interface with the package's real small interface: keep `index.ts` as the public entry point, move behavior into `lib/`, and rewrite `tests/<name>.test.ts` to exercise the behavior through `../index`.

Completion criterion: `bun run check` passes with the new package included.

## Change the generator

Update `plopfile.js` and the matching template in `plop-templates/package/` together so generated packages keep following `packages/README.md`. Template paths are relative to the repo root; generated paths use the `{{dashCase name}}` and `{{pascalCase name}}` Handlebars helpers.

Prove the change on a throwaway package:

```sh
bun run plop package zzz-probe
bun run check
rm -rf packages/zzz-probe
```

Completion criterion: the throwaway package passes `bun run check` (typecheck, boundary rules, and tests) and is removed afterward.
