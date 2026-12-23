// @ts-check
import { existsSync } from "node:fs";
import path from "node:path";

const PACKAGE_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** @param {import("plop").NodePlopAPI} plop */
export default function (plop) {
  plop.setGenerator("package", {
    description:
      "Cria um pacote deep-module em packages/ (entry point na raiz, lib/ privado, tests/).",
    prompts: [
      {
        type: "input",
        name: "name",
        message: "Nome do pacote (kebab-case, sem escopo):",
        validate(value) {
          if (!PACKAGE_NAME_PATTERN.test(value)) {
            return "Use kebab-case: letras minúsculas, números e hífens (ex.: billing-core).";
          }
          const dir = path.resolve(plop.getPlopfilePath(), "packages", value);
          if (existsSync(dir)) {
            return `Já existe packages/${value}.`;
          }
          return true;
        },
      },
    ],
    actions: [
      {
        type: "add",
        path: "packages/{{dashCase name}}/package.json",
        templateFile: "plop-templates/package/package.json.hbs",
      },
      {
        type: "add",
        path: "packages/{{dashCase name}}/index.ts",
        templateFile: "plop-templates/package/index.ts.hbs",
      },
      {
        type: "add",
        path: "packages/{{dashCase name}}/lib/impl.ts",
        templateFile: "plop-templates/package/impl.ts.hbs",
      },
      {
        type: "add",
        path: "packages/{{dashCase name}}/tests/{{dashCase name}}.test.ts",
        templateFile: "plop-templates/package/test.ts.hbs",
      },
    ],
  });
}
