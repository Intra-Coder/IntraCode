# Módulos por domínio no Orchestrator, no store e no piloto

Três arquivos concentravam 48 mil linhas: `apps/orchestrator/src/index.ts`, `packages/store/lib/store.ts`
e `apps/runner/src/pilot.integration.ts`. Duas funções tinham mais de 11 mil linhas cada. A análise de
fluxo do TypeScript estourava a pilha nelas, e o typecheck passava ou falhava conforme a execução.

## Decisão

- **Store**: `FactoryStore` só possui o pool. Cada operação é uma função de um módulo de domínio em
  `packages/store/lib` que recebe o pool, e a classe a expõe em uma linha. Módulos chamam uns aos
  outros por import, nunca pela classe.
- **Orchestrator**: `orchestrator-context.ts` reúne o que as rotas compartilham. Cada arquivo de
  `routes/` responde às requisições de um domínio e devolve `null` para as demais. `server.ts` aplica
  o contrato local e percorre as rotas; `index.ts` inicia o processo.
- **Piloto**: `pilot-harness.ts` possui banco, processos e clientes. Cada `pilot-*.ts` prova um
  conjunto de cenários e declara no tipo de entrada os fatos que recebe dos anteriores.
  `pilot.integration.ts` declara de quais outros cada conjunto depende e os reúne em cinco grupos;
  `pilot.ts` roda os grupos ao mesmo tempo, sem compartilhar banco, portas ou diretórios.

A interface pública dos pacotes, as rotas HTTP e o esquema do banco não mudaram.

## Consequências

- `tsc --noEmit` passa sem aumentar a pilha.
- Uma operação nova entra no módulo do seu domínio. Um domínio novo ganha seu próprio módulo.
- Testes que substituíam um método da classe para alterar outro não funcionam mais; eles preparam o
  estado no PostgreSQL.
- `bun run check` executa as mesmas verificações em paralelo (`tools/ci/gate.ts`) e inclui
  `deps:check`, que exige versões exatas, lockfile atual e dependências declaradas por workspace.
