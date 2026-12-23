# Verificação do piloto de inventário e limpeza — spec #1 (18/12/2026)

## Resultado

- Data: 18/12/2026
- Branch de correção: `fix/review-spec-1` (base `integration/spec-1` em `b0db09b`)
- Comando de contrato: `bun run test:pilot` (Orchestrator, Runner e PostgreSQL locais; portas
  `14310` e `14311`; OpenCode substituído pelo fixture)
- Resultado: `PASS` — capacidade, retry, autonomia, heartbeat, timeout, fallback, autorização,
  crash/reinício, expiração por TTL, orçamento de cache com excedente pendente, limpeza periódica e
  sob pressão, retomada idempotente da limpeza após reinício, inventário, limpeza idempotente,
  recuperação, proveniência/adapter de banco, conexão ativa adiando a limpeza, banco desconhecido
  intacto e estágio/pendências reais em API/CLI/dashboard.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 95 testes passando
  (15 arquivos), sem exigir PostgreSQL.

## O que o piloto exercitou

- Um Run real em worktree descartável criada a partir de um clone temporário do repositório
  consumidor; a worktree foi criada pela IntraCode fora do checkout principal e removida ao final do
  Run.
- O checkout principal do clone consumidor permaneceu limpo (`git status --porcelain` vazio) e
  `git worktree list --porcelain` não continha mais o caminho da worktree do Run.
- Recursos registrados pelo Runner de produção: worktree, diretório temporário, cache do Run
  (`XDG_CACHE_HOME`), processo do Harness, descendente de serviço local observado no grupo de
  processos com prova `process-and-path`, e banco temporário contratado pelo adapter PostgreSQL
  (`FACTORY_PROVISION_RUN_DATABASE=1`) com marcador canônico `run:<runId>`.
- Limpeza ao fim do Run removeu worktree, cache, temporário e banco próprio somente após Entrega
  persistida; o descendente de serviço local foi encerrado pela identidade registrada e o diretório
  remanescente apareceu como pendência própria no inventário.
- Conexão PostgreSQL ativa aberta fora do grupo do Harness adiou a remoção do banco; após o
  encerramento da sessão, a reconciliação removeu o banco e sincronizou o Run.
- Crash/reinício preservou trabalho não persistido em `recovery/` com bundle Git checksumado de
  commits locais; as cópias de recuperação apareceram como recursos próprios pendentes no
  inventário e no resumo do heartbeat.
- Recursos desconhecidos permaneceram intactos: diretório de Run sem manifesto válido (com
  arquivo marcador) e banco legado `exemplo_test_*` criado para o teste ficaram listados como
  desconhecidos e não foram removidos.
- Manifestos cujos artefatos obrigatórios foram adulterados não autorizaram limpeza periódica; o
  mesmo valeu para prova de Entrega adulterada.
- A retomada de manifesto parcial e a repetição da limpeza não duplicaram desfechos nem eventos;
  o Orchestrator deduplicou evento de limpeza pela chave de idempotência persistida no store.
- Dashboard (módulo cliente servido em `/dashboard.js`), `/api/runners`, `/api/status` e
  `bun run sf -- status` foram confrontados com os dados reais do resumo, incluindo contagens de
  próprios/desconhecidos, bytes, idade, orçamento de cache, recuperação e serviço local.

## Confirmações de resíduo

- Nenhum listener permaneceu nas portas `14310`, `14311`, `14410` ou `14411` após a execução.
- Nenhum processo Runner, Orchestrator ou fixture do piloto permaneceu ativo.
- Os bancos de fixture criados pelo piloto (controle, banco próprio contratado, banco com conexão
  ativa adiada e banco legado de teste) foram removidos no `finally`; os bancos legados reais
  `exemplo_test_*` do cluster local não foram tocados.
- A worktree descartável e a raiz de runtime temporária foram removidas ao final do piloto.

## Atualização — revisão do PR #64, ciclo 1 (18/12/2026)

- O fixture do Harness passou a deixar arquivos no `TMPDIR` (`.bun-fixture.so` e `opencode/`),
  como o binário real do OpenCode 2.5.0 faz a cada invocação. Com o `TMPDIR` em `<runRoot>/tmp`,
  o piloto falha: o Run de sucesso não chega a `succeeded` (`integration timeout`). Com o
  `TMPDIR` em `<runRoot>/cache/tmp`, o piloto volta a `PASS`, e o cache, incluindo esses
  arquivos, é removido após a Entrega persistida.
- O Run interrompido por crash não tem commits locais, então a cópia em `recovery/` registra o
  HEAD igual ao commit base e não inclui bundle Git. O bundle autônomo para commits locais
  continua coberto pelo teste unitário de recuperação.
- Execução: PostgreSQL 16 local com socket em `/tmp`, a partir de um clone completo do
  repositório, porque o fixture clona `.` e não funciona em clone parcial. Não ficaram
  listeners, processos, raízes `/tmp/sf-pilot-*` nem bancos de fixture.
