---
name: adicionar-operacao
description: Use ao criar ou mudar uma operação estruturada da IntraCode (OPERATION_KINDS), como cancel-run ou publish-spec. Lista os lugares que precisam mudar juntos para API, CLI, MCP e painel continuarem iguais.
metadata:
  version: "1.0.0"
---

# Adicionar uma operação estruturada

Uma operação é a única forma de uma pessoa produzir efeito. Defina o efeito antes do código: quem pode,
em que autonomia, e o que acontece se ela for repetida.

## Ordem

1. `packages/core/lib/operations.ts`: inclua o nome em `OPERATION_KINDS` e a definição em
   `OPERATION_CATALOG`. Efeito que escreve pede `minimumAutonomy` maior que zero e
   `requiresConfirmation: true`. Campo que não é texto ou número entra em `structured`.
2. Efeito: um arquivo de operações em `apps/orchestrator/src/`, incluído em `EFFECTS` de
   `control-operations.ts`. Recuse com `StoreError("operation-rejected", motivo)`; não crie outra rota.
3. Estado novo: módulo em `packages/store/lib/` com o próprio `*_SCHEMA`, chamado por `schema.ts`.
4. CLI: a função que monta o corpo fica em um arquivo do assunto, não em `index.ts`. A linha de uso vai
   para o texto de ajuda.
5. Painel: rótulo de cada campo novo em `FIELD` de `apps/web/src/operations.tsx` e um `OperationButton`
   onde a decisão é tomada. O MCP lê o catálogo e não precisa de código.

## Testes que falham até você atualizar

- `packages/core/tests/operations.test.ts`: um exemplo de `input` por operação.
- `apps/mcp/src/index.test.ts`: a lista de ferramentas.
- `docs:check`: uso da CLI em `docs/reference/cli.md` e assinaturas dos exports.

Teste o efeito pela API, com PostgreSQL real, incluindo a repetição e a recusa. O modelo é
`apps/orchestrator/src/ci-operations.test.ts`.
