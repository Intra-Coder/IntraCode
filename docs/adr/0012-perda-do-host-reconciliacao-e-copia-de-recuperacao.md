# Queda do Orchestrator, perda do host e cópia de recuperação checksumada

O piloto local já preservava artefatos no PostgreSQL e retomava manifestos após queda do
Runner, mas não reconhecia explicitamente a queda do processo do Orchestrator nem a perda
do host do Runner. Sem isso, um Run atribuído podia ser executado de novo ou reconciliado
com sucesso/Limpeza falsos quando o runtime local não existia, e o trabalho não persistido
não tinha referência verificável no manifesto. Este ADR registra o contrato do ticket #22,
sempre sujeito aos ADRs 0002, 0003, 0005, 0006, 0007, 0009 e 0010.

## Orchestrator sem coordenação em memória

O Orchestrator continua sendo a autoridade persistente. Reiniciar o processo com o mesmo
PostgreSQL recompõe Runs, atribuições, tentativas reservadas (`runs.attempts`), artefatos e
eventos sem estado de coordenação em memória. Na inicialização, o Orchestrator resume o
estado persistido e registra `orchestrator.rehydrated` com contagens de Runs, Runs ativos,
tentativas, artefatos, eventos, projetos e Runners, sem conteúdo nem segredos.

As transições de status e a sincronização de resultado continuam condicionadas à
identidade do Runner atribuído (`assigned_runner`) e ao estado persistido. Repetir a mesma
transição terminal, reenviar um artefato idêntico ou repetir uma limpeza já registrada é
idempotente: não duplica status, `artifact.recorded`, `cleanup.*` nem eventos de
reconciliação. O endpoint `GET /api/runs?assignedRunner=ID&active=true` lista apenas Runs
`assigned`/`running` atribuídos ao Runner, para que ele reconheça perda de runtime sem
consumir fila nova.

## Reconhecimento de perda do host

Um Runner que retorna reconhece perda do host quando um Run ativo atribuído a ele não
possui manifesto válido, raiz de runtime ou worktree esperada. Em manifestos válidos, a
worktree é esperada nas fases `running`, `delivered` e `cleanup-deferred`, salvo quando o
próprio registro de Limpeza já comprova a worktree removida ou ausente. Um Run novo apenas
`assigned` e sem raiz de runtime continua elegível para execução normal.

Nesse caso o Runner:

- não inicia o Harness nem executa o Run novamente, e não marca `succeeded` nem Limpeza
  concluída;
- encerra o Run como `failed` (ou `blocked` quando o contrato de preservação assim exigir)
  com motivo de Recuperação (`result.reason: "recovery"` e
  `result.recovery.reason: "host-loss"`), registrando o que foi preservado e onde;
- preserva o que existir: copia runtime existente para a área de recuperação, mantém
  artefatos persistidos no PostgreSQL, verifica os artefatos obrigatórios (`report` e
  `run-summary`) pela API com checksum SHA-256 e registra ausência sem inventar artefato;
- lista runtime desconhecido no inventário sem removê-lo, sem modificar manifesto inválido
  nem sobrescrever arquivos de terceiros.

A ausência de manifesto ou de artefato obrigatório nunca autoriza marcar Entrega
persistida. Um artefato obrigatório só é recuperável pela API quando o conteúdo existe e
corresponde ao checksum SHA-256 armazenado; a transição para `succeeded` continua exigindo
os dois artefatos obrigatórios verificados.

## Cópia de recuperação e manifesto

Trabalho não persistido continua sendo copiado para
`<runtimeRoot>/recovery/<runId>/<relativePath>`, fora do checkout principal do projeto e
da worktree, com `.factory-recovery.json`, checksum por arquivo e checksum agregado. O
manifesto `ownership.json` permanece `version: 1` e ganha o campo aditivo opcional
`recovery` (ausente ou `null` em manifestos antigos), registrando:

- `path`: diretório canônico da cópia dentro de
  `<runtimeRoot>/recovery/<runId>/<relativePath>`;
- `checksum`: checksum agregado SHA-256 da cópia;
- `files`: caminhos relativos, tamanhos e checksums SHA-256 por arquivo;
- `reason`, `createdAt`, `kind` (`worktree`, `temp-dir` etc.), `relativePath` e
  `baseCommit`, além de `head`/`status` quando disponíveis.

O manifesto registra a cópia da worktree como referência principal quando existe, mantendo
as cópias por recurso em `cleanup.preserved[].recovery`. Leitura e escrita rejeitam
referências fora da área de recuperação do Run, caminhos relativos com `..`, checksums
inválidos ou campos malformados. A cópia pode ser verificada novamente contra o checksum
agregado e os checksums por arquivo (`verifyRecoveryCopy`). A prova de restauração de
código e o gate de autorização de escrita que consomem essa referência pertencem ao ticket
#23.

## Eventos distintos

A auditoria distingue queda, reconciliação, preservação e verificação sem guardar conteúdo
sensível:

- `orchestrator.rehydrated` — reinício do Orchestrator com o estado recomposto;
- `host.lost` — Runner reconheceu perda de manifesto, runtime ou worktree;
- `recovery.preserved` — referência checksumada do que foi preservado localmente e dos
  artefatos persistidos;
- `artifact.verified` — verificação de cada artefato obrigatório, com checksum ou motivo de
  ausência;
- `run.reconciled` — desfecho da reconciliação de Recuperação do Run.

Os eventos de reconciliação carregam assinatura determinística no payload para que uma
retomada após falha parcial não os duplique. Eventos existentes (`run.<status>`,
`cleanup.*`, `context.*`, `artifact.recorded`) continuam válidos.

## Verificação

`bun run check` cobre o manifesto e a cópia de recuperação, validação de referências,
reconciliação de manifesto sem worktree, runtime ausente, manifesto inválido preservado,
runtime desconhecido intacto, transições idempotentes e reidratação do Orchestrator.
`bun run test:pilot` mata o processo do Orchestrator durante um Run e reinicia com o mesmo
PostgreSQL; mata o Runner, remove sua raiz de runtime e reinicia, confirmando ausência de
sucesso ou Limpeza falsos, eventos distintos e recuperação dos artefatos persistidos sem o
Runner original.
