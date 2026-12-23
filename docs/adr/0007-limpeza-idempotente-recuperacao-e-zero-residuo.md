# Limpeza idempotente por recurso, recuperação fora do checkout e zero resíduo em bloqueio

A limpeza ao fim do Run já removia apenas a worktree depois de comprovar a Entrega. Este ADR
registra como worktrees, diretórios temporários, caches e processos passam a ser avaliados pelo
mesmo contrato, onde o trabalho não persistido é preservado e como repetições continuam sem efeito.

## Registro de limpeza no manifesto

O manifesto `ownership.json` continua `version: 1` e recebe dois campos opcionais:

- `cleanup`: desfecho da avaliação com `outcome` (`completed`, `deferred` ou `blocked`), `reasons`,
  `freedBytes`, `resources`, `removed`, `preserved`, `deferred` e `worktreeRemoved`. Cada item de
  `resources` tem identidade estável (`id`), `kind`, `path`/`name`, `outcome` (`removed`,
  `preserved`, `deferred` ou `absent`), `reasons`, `freedBytes` e, quando preservado, `recovery`.
- `cleanupEventSignature`: assinatura canônica do último desfecho enviado em eventos.

Desfechos terminais (`removed`, `preserved`, `absent`) são mantidos em repetições. Recursos já
ausentes viram `absent` sem nova remoção ou falha; recursos adiados são reavaliados. O mesmo
registro aparece uma única vez no manifesto, em `result.cleanup` do Run e no evento
`cleanup.completed`, `cleanup.blocked` ou `cleanup.deferred`, com deduplicação pela assinatura.

## Prova de propriedade, consumidores e processos

- **worktree, temp-dir, cache**: a prova `run-path` precisa apontar para o caminho canônico dentro
  da raiz de runtime do Run, sem symlink, `..` ou divergência do caminho declarado. `lsof` verifica
  consumidores; inspeção inconclusiva (`-1`) adia a limpeza.
- **processo e descendentes**: a identidade capturada na criação (`pid`, `pgid`, `startedAt` e
  comando) é comparada com o processo vivo. Comando deixa de ser apenas o marcador histórico
  `opencode`; o marcador continua aceito para manifestos antigos. Identidade divergente ou PID
  reutilizado nunca recebe sinal e adia a limpeza. Processo já ausente é `absent`. Identidade
  confirmada recebe `SIGTERM` no grupo e `SIGKILL` apenas se ainda corresponder após a carência.
- **banco e navegador/serviço local**: a política do core já cobre os kinds, mas a remoção no Runner
  fica adiada até o adapter local da fatia seguinte.

## Área de recuperação

Trabalho não persistido de worktree ou diretório temporário (alterações, arquivos ignorados ou não
rastreados, commits locais, evidência corrompida ou Run sem Entrega verificada) é copiado para
`<runtimeRoot>/recovery/<runId>/<relativePath>`, fora do checkout principal do projeto. A cópia
inclui os arquivos de trabalho (sem `.git`), um `.factory-recovery.json` com motivo, metadados Git
quando disponíveis, checksum por arquivo e checksum agregado. A preservação bloqueia o descarte: o
Run fica `blocked` (ou `failed` quando não houve Entrega) e a fase não vira `cleaned`. O inventário
trata `recovery/` como área preservada registrada em manifesto, não como resíduo desconhecido.

## Admissão sem resíduo

A checagem de capacidade continua antes de criar raiz de Run, worktree, processo do Harness ou
qualquer diretório de runtime; um Run bloqueado por capacidade ou política não deixa esses
resíduos. O lock de single-runner do host serializa limpeza e reconciliação.

## Atualização — ticket #16

A remoção de bancos temporários e o encerramento de navegador/serviço local, adiados na seção
anterior, foram implementados com o contrato de proveniência, adapter local e prova
`process-and-path` registrado no [ADR 0008](0008-bancos-temporarios-e-servicos-locais.md).

## Atualização — ticket #17

TTL por tipo, orçamento de cache por Runner/projeto e limpeza periódica ou sob pressão foram
implementados com o contrato registrado no
[ADR 0009](0009-expiracao-orcamento-de-cache-e-limpeza-periodica-sob-pressao.md).

## Atualização — correções da revisão da spec #1

- A limpeza reutiliza um módulo único de prova de propriedade e metadados de tipo do core; a
  avaliação de elegibilidade é calculada uma única vez por recurso.
- A área de recuperação preserva commits locais em um bundle Git autônomo dentro da cópia, com
  checksum próprio incluído no checksum agregado. Cópias de recuperação nunca são sobrescritas:
  uma nova preservação gera caminho único e preserva as anteriores.
- A preservação de um recurso `process-and-path` cujo processo e diretório já não existem vira
  `absent` (sucesso idempotente), mantendo adiamento quando apenas um dos dois existe ou quando a
  identidade diverge.
- A identidade de processo registra o `pgid` real e a linha de comando completa; o marcador
  histórico `opencode` continua aceito para manifestos antigos. PID reutilizado ou comando
  divergente nunca recebem sinal.
- A varredura periódica/sob pressão reverifica os artefatos obrigatórios e checksums em disco e
  alterações locais antes de autorizar limpeza; um flag `deliveryProof` adulterado não basta.
- Eventos `cleanup.*` enviam chave de idempotência; o store deduplica por índice único parcial
  (`events.idempotency_key`), cobrindo a janela de crash entre envio e gravação da assinatura.
- Recursos derivados de manifesto v1 legado são materializados antes de observar bancos em
  `failRun` e `cleanupRunResources`, preservando worktree/tmp/processo.
- A limpeza e o inventário foram divididos por responsabilidade (`ownership`, `recovery`,
  `cleanup-*`, `inventory-scan`, `inventory-tracker`) sem alterar o contrato público.

## Atualização — revisão do PR #64 (ciclo 1)

- O `TMPDIR` do Harness fica em `<runRoot>/cache/tmp`, dentro do recurso `cache` regenerável.
  O binário do OpenCode (Bun compilado) extrai módulos nativos para o `TMPDIR` a cada invocação
  (`.bun-*.so`, `opencode/`) e não os remove. Com o `TMPDIR` em `tmp`, todo Run com Entrega
  persistida terminava `blocked`. `FACTORY_RUN_TMP_DIR` continua apontando para `tmp`, que
  segue preservado em `recovery/` quando não está vazio. O Runner só remove `tmp` se ele estiver
  vazio; caso contrário, deixa a decisão para a Limpeza em vez de abortar o Run.
- O bundle Git da cópia de recuperação só é criado quando o HEAD da worktree difere do commit
  base do Run. Sem commits locais, a cópia registra o HEAD e não duplica o histórico do projeto.
  Com commits locais, o bundle continua autônomo.
- Uma identidade de processo incompleta na criação do Harness (`ps` falhou logo após o spawn)
  não é registrada, porque invalidaria o manifesto. A observação do grupo de processos tenta
  registrar o líder de novo depois da tentativa.
