# Piloto da revisão da spec #5 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch de correção: `fix/spec-5-code-review` (base `integration/spec-5-github-issues` em `c86af85`)
- Comando de contrato: `FACTORY_PILOT_PORT=15320 FACTORY_PILOT_LOCK_PORT=15321 bun run test:pilot`
  (Orchestrator, Runner e PostgreSQL locais; portas `15320`, `15321` e GitHub fixture em `15322`;
  OpenCode substituído pelo fixture; sem rede externa nem credenciais reais)
- Resultado: `PASS` — capacidade, retry, linhagem, resposta humana (inclusive respostas humanas
  distintas criando sucessores próprios em PostgreSQL real), contexto, autonomia, heartbeat,
  timeout, fallback, autorização, prova de restauração de código e gate de escrita, contrato de
  entrega de código vinculado a Run/Task/base/commit/evidências obrigatórias, publicador isolado
  com branch próprio, push verificado, PR em rascunho, recusa de `main`/base/promoção `dev`→`main`
  pela API de publicação, limpeza segura de branch próprio após falha de PR sem branch órfão,
  preservação de `forcePush=true` em retry, idempotência após resposta perdida/crash, comentário
  de bloqueio (inclusive em bloqueios por reconciliação de recursos compartilhados), resposta
  humana via GitHub, sanitização de segredos em triggers/eventos/prompts/artefatos, auditoria de
  triggers idempotente, Decompose com sub-Issues/comentário, vínculos de recorte, escopos de
  host/projeto, permit em duas fases, bloqueios sem processo, conflito real de Runner, watchdog
  de TTL, preservação de trabalho sujo, fontes de progresso, reconciliação de zero linhas,
  takeover imediato, concorrência, idempotência e API/CLI/dashboard.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 338 testes passando
  (41 arquivos), sem exigir PostgreSQL.

## Confirmações de resíduo

- O piloto verifica antes e depois dos Runs que o checkout principal do fixture permaneceu
  intacto (`git rev-parse HEAD` igual e `git status --porcelain` inalterado).
- As worktrees descartáveis de cada Run ficaram fora do checkout principal; worktrees publicadas e
  limpas foram removidas, enquanto worktrees com entrega não publicada ou bloqueada permaneceram
  preservadas para recuperação conforme o contrato.
- O piloto removeu no `finally` a raiz temporária, os bancos de fixture criados e os processos
  auxiliares; nenhum listener permaneceu nas portas `15320`, `15321` ou `15322`.
- Branches remotas de Runs publicados permaneceram apenas quando havia PR em rascunho vinculado;
  na falha de criação de PR a branch própria do Run foi removida e `dev`/`main` permaneceram no
  commit inicial.
