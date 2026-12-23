# Pacotes

Cada diretório em `packages/` é um **módulo profundo**: muita responsabilidade atrás de uma
interface pequena. A superfície pública de um pacote são seus **entry points** — os arquivos na
raiz do pacote. Tudo em subpastas é implementação privada. Os pacotes são planos: um filho
imediato de `packages/`, sem pacotes aninhados.

## Forma copy-me

```ts
// packages/<name>/index.ts (entry point)
import { compute } from "./lib/impl";

export function doThing(input: string): string {
  return compute(input);
}
```

```ts
// packages/<name>/lib/impl.ts (privado)
export function compute(input: string): string {
  return input.trim();
}
```

```ts
// packages/<name>/tests/name.test.ts (importa só pelo entry point)
import { describe, expect, test } from "bun:test";
import { doThing } from "../index";

describe("<name>", () => {
  test("works through the entry point", () => {
    expect(doThing(" x ")).toBe("x");
  });
});
```

- `index.ts`, `client.ts`, `server.ts`, … — **entry points** na raiz do pacote. Adicionar um entry
  point é só criar outro arquivo na raiz; não é preciso mexer no config.
- `lib/` — implementação privada, livre para importar outros arquivos do próprio pacote.
- `tests/` — testes e fixtures, privados ao pacote.
- `packages/example/` é um template copy-me: copie a forma ou apague-o.

**Evite barrels.** Não crie um `index.ts` que faz `export *` de uma subárvore inteira. Exponha
vários entry points pequenos, cada um com uma interface coesa, em vez de funilar tudo por um
`index.ts` gigante. Um entry point pode reexportar explicitamente os símbolos públicos do pacote
quando a interface pública é única.

## Regras

Rode `bun run lint:boundaries` (também roda dentro de `bun run check`). A configuração está em
`.dependency-cruiser.cjs`.

1. **Entry-point boundary**: código da aplicação importa apenas entry points de um pacote (seus
   arquivos na raiz), nunca arquivos em suas subpastas.
2. **Intra-package freedom**: arquivos de um pacote importam uns aos outros livremente; para outro
   pacote, alcançam apenas os entry points, nunca os internals.
3. **Tests through entry points**: testes em `tests/` exercitam o pacote pelos entry points como
   qualquer consumidor; podem importar fixtures do próprio `tests/`, mas nunca internals de nenhum
   pacote — nem do próprio. A pasta `tests/` também é privada: nada fora de testes importa fixtures.
4. **No cycles**: sem ciclos de dependência.
