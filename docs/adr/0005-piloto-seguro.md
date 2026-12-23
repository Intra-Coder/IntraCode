# O piloto só descarta uma worktree intacta após releitura da entrega

Uma referência remota não cobre arquivos locais; um arquivo tar sem `.git` não preserva commits.
O piloto aceita relatórios de leitura. O nível de autonomia limita as Tasks, mas não concede
escrita, integração ou publicação. O OpenCode recebe uma lista de ferramentas de leitura; isso
não substitui isolamento de sistema operacional. Use somente configurações e projetos confiáveis.

## Decisão por tentativa

O Orchestrator cruza catálogo, tier e `allowedModels` (`provedor/modelo#esforço`). Reserva cada
tentativa atomicamente no PostgreSQL, até `maxAttempts` (padrão 2). Catálogo vazio, política
desconhecida ou lista ausente não autorizam execução. Timeout, cota ou indisponibilidade
reconhecida permitem consultar a próxima opção. Recusa de acesso e erro não classificado encerram
a tentativa sem fallback. O limite conta tentativas, não dinheiro. As cadeias atuais usam um provedor.

## Retomada

Reinicie o serviço com o mesmo banco, identificador de Runner, porta de trava e diretório de
Runtime. Inspecione `bun run sf -- run show RUN_ID --json` e `runs/RUN_ID/ownership.json`:

- `running` interrompido antes da entrega: o Runner valida o contexto persistido e o manifesto,
  tenta encerrar o grupo identificado e registra falha. Preserve o diretório para inspeção. Saída
  temporária pode conter dados sensíveis.
- `delivered`: valida a cópia local `runs/RUN_ID/context.json` contra o manifesto e o Orchestrator,
  repete a gravação idempotente (sem duplicar `artifact.recorded`) e verifica os dois conteúdos. Se
  faltar prova ou o contexto divergir, preserve o diretório, confira hashes e disponibilidade do
  banco. Não edite o manifesto para liberar a fila.
- `cleanup-deferred`: valide o contexto e confira `lsof +D CAMINHO` e
  `git -C CAMINHO status --ignored`. O Runner aguarda consumidores e repete a inspeção. Alterações
  encerram o Run como `blocked`; recupere o trabalho manualmente antes de qualquer descarte.
  `retry` não transporta arquivos.
- `cleaned` ou `failed` com resultado não sincronizado: reenvia o resultado sem executar o modelo.
- Contexto ausente, corrompido, adulterado, divergente ou de versão desconhecida encerra o Run
  como `failed` com motivo seguro, sem iniciar o Harness, marcar sucesso ou remover a worktree;
  runtime, worktree e cópia local são preservados. Manifestos antigos sem a referência de contexto
  não são retomados como sucesso e exigem inspeção manual. A reconciliação é idempotente e não
  repete status, artefatos ou limpeza para manifesto já `synced`.

Sem acesso ao Runner, recupere os dois conteúdos pela [API](../../README.md). O PostgreSQL
local protege contra perda da worktree, não contra perda do disco inteiro. O piloto pressupõe
um Runner por host, sem consumidores invisíveis ao `lsof`. A inspeção não é uma trava contra
outros usuários. Manifestos antigos sem identidade do Runner exigem inspeção manual.

Cada Run também publica um pacote de contexto versionado (`run-context`), inspecionável por
`GET /api/runs/RUN_ID/context` e `bun run sf -- run context RUN_ID`; retry e resposta humana criam
um novo Run vinculado ao anterior. O snapshot de execução é empacotado antes do Harness e
finalizado uma única vez na transição terminal com evento `context.finalized`, preservando o
checksum que orientou a execução. O Runner copia o contexto validado para
`runs/RUN_ID/context.json`, fora da worktree, antes de iniciar o Harness; a cópia sobrevive à
remoção da worktree e é conferida contra o manifesto e o Orchestrator na retomada. A ausência,
corrupção, divergência ou versão desconhecida do contexto bloqueia retry/resposta e impede a
retomada segura, preservando o runtime e a worktree; artefato removido ou corrompido não é
recriado. O formato, os limites e o contrato do Runner estão no
[ADR 0011](0011-contexto-por-run.md).

## Atualização — ticket #22

A queda do processo do Orchestrator recompõe o estado do PostgreSQL sem coordenação em
memória. Quando o Runner retorna sem manifesto válido, raiz de runtime ou worktree de um
Run ativo atribuído a ele, reconhece a perda do host, não marca sucesso nem Limpeza
concluída e reconcilia o Run como `failed`/`blocked` com motivo de Recuperação, preservando
o que existir e mantendo os artefatos persistidos recuperáveis e verificados pela API. O
manifesto `ownership.json` registra a referência e o checksum da cópia de recuperação fora
do checkout principal; runtime desconhecido é apenas listado. O contrato completo e os
eventos distintos (`host.lost`, `recovery.preserved`, `artifact.verified`,
`run.reconciled`, `orchestrator.rehydrated`) estão no
[ADR 0012](0012-perda-do-host-reconciliacao-e-copia-de-recuperacao.md).
