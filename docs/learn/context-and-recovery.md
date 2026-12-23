# Contexto, recuperação e limpeza

## <a id="contexto-por-run"></a>Contexto por Run

Reconstruir o estado a partir da conversa do Harness espalha fatos e pode vazar segredos ou raciocínio privado. O **Contexto por Run** (também chamado de **Contexto do Run**) é o pacote versionado montado pelo Orchestrator a partir do estado persistido.

O pacote contém fatos delimitados para retomada sem conversa e sem raciocínio privado do Harness. Ele guarda identidade do Run, Task, ticket, prompt, projeto e resumo da política, base, requisitos, tentativas, artefatos verificados, estado de entrega, estado de limpeza, referências de recuperação e resumo do [Run anterior](#run-anterior). A serialização é JSON canônico com checksum SHA-256. O limite padrão é de 65.536 bytes (`FACTORY_RUN_CONTEXT_MAX_BYTES`). Campos proibidos, chaves desconhecidas e padrões de segredo fazem a validação falhar fechada. A API pública expõe [`buildRunContext`](../reference/core/context-recovery.md#buildRunContext) e [`RunContext`](../reference/core/context-recovery.md#RunContext).

```ts
import { buildRunContext } from "@software-factory/core";

const context = buildRunContext({
  run: {
    id: "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
    task: "implement",
    ticketRef: "ABC-42",
    prompt: "Corrigir o cálculo de frete.",
    createdAt: "2026-12-19T12:00:00.000Z",
  },
  project: {
    id: "exemplo",
    name: "Exemplo",
    baseBranch: "dev",
  },
  base: {
    ref: "refs/remotes/origin/dev",
    commit: "a".repeat(40),
  },
  requirements: { diskMb: 2048, memoryMb: 1024, cpuCores: 1 },
});
console.log(context.version, context.delivery.state);
```

<details>
<summary>Detalhe: truncamento e conteúdo proibido</summary>

Quando o pacote excede o limite, apenas `recovery.references`, `previousRun.artifactChecksums` e `attempts` podem ser truncados, nesta ordem, e o campo `truncated.fields` registra o corte. Identidade, prompt, base, requisitos, artefatos, prova de entrega e estado de limpeza nunca são truncados. Chaves como `reasoning`, `transcript`, `messages`, `env`, `apiKey`, `token`, `password`, `stdout` e `stderr` são proibidas. O pacote `run-context` é auxiliar e não substitui `report` e `run-summary` na regra de sucesso.

</details>

O Contexto do Run é empacotado no [Snapshot de execução](#snapshot-de-execucao) e reconstruído no [Contexto finalizado](#contexto-finalizado). Ele sustenta [Retry](#retry), [Resposta humana](#resposta-humana), [Recuperação](#recuperacao) e [Reatribuição](capacity.md#reatribuicao).

## <a id="snapshot-de-execucao"></a>Snapshot de execução

Sem registrar qual contexto orientou a execução, não se sabe depois se o Run executou com os fatos corretos. O **Snapshot de execução** é o Contexto do Run empacotado na transição para `running`, antes do Harness.

O snapshot grava o contexto que orientou a execução e emite `context.packaged` com versão, checksum, identificador do artefato e bytes, sem conteúdo nem segredos. O checksum do snapshot permanece no histórico e vira `previousChecksum` na finalização. Runs que já nascem terminais, como bloqueio por capacidade ou política, gravam diretamente o contexto terminal. A API pública expõe [`verifyRunContext`](../reference/core/context-recovery.md#verifyRunContext).

```json
{
  "event": "context.packaged",
  "version": 1,
  "checksum": "sha256:9b0f...",
  "bytes": 1840
}
```

O snapshot é a âncora do [Contexto finalizado](#contexto-finalizado). O Runner guarda uma [Cópia local do contexto](#copia-local-do-contexto) antes de iniciar o Harness.

## <a id="contexto-finalizado"></a>Contexto finalizado

O estado final do Run contém tentativas, artefatos, entrega e limpeza que não existiam no início. O **Contexto finalizado** é o Contexto do Run reconstruído deterministicamente na transição terminal e finalizado uma única vez com evento `context.finalized`.

A finalização preserva o checksum do Snapshot de execução em `previousChecksum` e emite o novo checksum. Repetir a finalização não altera o artefato nem duplica o evento. Depois de persistido, o artefato `run-context` nunca é recriado ou substituído fora da finalização terminal. Se o artefato foi removido, corrompido ou divergiu do histórico, a finalização falha de forma segura e registra `context.packaging_failed` com motivo seguro.

```text
Snapshot de execução (antes do Harness)   checksum A
  → transição terminal
  → Contexto finalizado (uma vez)          checksum B, previousChecksum = A
```

O Contexto finalizado está disponível na API e em `run context`. Ele alimenta a revisão, a recuperação e o [Run anterior](#run-anterior).

## <a id="copia-local-do-contexto"></a>Cópia local do contexto

Se o Orchestrator ou o banco local ficar indisponível, o Runner ainda precisa provar qual contexto usou. A **Cópia local do contexto** é a cópia verificada do Snapshot de execução gravada pelo Runner em `runs/<runId>/context.json`, fora da worktree.

O Runner confere a cópia contra o manifesto de ownership e contra o Orchestrator antes de iniciar o Harness. Na retomada, a cópia e o contexto do Orchestrator são conferidos novamente. Ausência, corrupção, adulteração, divergência ou versão desconhecida encerram o Run como falha segura e preservam runtime e worktree. A cópia sobrevive à remoção da worktree e continua verificável pelo checksum registrado.

```text
runs/<runId>/context.json   ← cópia local do snapshot (fora da worktree)
runs/<runId>/ownership.json ← manifesto com checksum e identidade
```

A cópia local não é fonte independente de verdade. A fonte continua sendo o Orchestrator e o contexto persistido.

## <a id="linhagem"></a>Linhagem

Um Run bloqueado termina, mas o trabalho pode continuar em outro Run. Sem registrar a relação entre os dois, a origem do novo Run se perde. A **Linhagem** é a relação persistida entre um Run e o [Run anterior](#run-anterior), usada por [Retry](#retry), [Resposta humana](#resposta-humana) e pela [Linhagem de Rework](delivery.md#linhagem-de-rework).

Cada sucessor tem identidade própria e guarda `previousRunId` e `lineageKind`. Os tipos são `retry`, `human-response` e `rework`. A Linhagem não herda sessão nem conversa; ela liga fatos persistidos. O Run original permanece intacto com status, resultado, artefatos, eventos e contexto.

```json
{
  "runId": "6c2a9f10-2a6b-4c7d-8e1f-3f1d2c9a7b4e",
  "previousRunId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  "lineageKind": "retry"
}
```

A Linhagem é a base do [Run anterior](#run-anterior) no contexto do sucessor. Ela aparece em [Retry](#retry) e em [Resposta humana](#resposta-humana).

## <a id="retry"></a>Retry

Reabrir um Run bloqueado ou reiniciar uma sessão apaga o histórico e mistura tentativas antigas com novas. O **Retry** é um novo Run com identidade própria, vinculado por Linhagem a um Run bloqueado, criado por `POST /api/runs/:id/requeue`.

O Retry não altera o Run bloqueado. Ele cria um sucessor `queued` com `previousRunId` e `lineageKind: "retry"`. O contexto do sucessor inclui o [Run anterior](#run-anterior) e os fatos verificados. O Retry passa pela mesma admissão, autonomia, [Regime de fila](queues-and-maintenance.md#regime-de-fila) e limite de [Orçamento](cost-and-metrics.md#orcamento) de qualquer Run. Quando o Run bloqueado pertence a uma [Missão](cost-and-metrics.md#missao), o Retry herda a Missão se nenhuma outra for informada. Repetir o pedido com o sucessor ainda ativo devolve o mesmo Run. Depois que o sucessor termina, um novo pedido cria outro Run.

```text
Run bloqueado A (preservado)
  → Retry cria Run B com linhagem retry
  → Run B passa pela admissão normal e executa com contexto próprio
```

O Retry é a primeira forma de continuar a partir de um bloqueio. A segunda é a [Resposta humana](#resposta-humana).

## <a id="resposta-humana"></a>Resposta humana

Um Run bloqueado não pode esperar por um humano dentro do processo. A **Resposta humana** é um novo Run com identidade própria, vinculado por Linhagem a um Run bloqueado, cujo prompt incorpora a resposta humana registrada.

A resposta humana chega por `POST /api/runs/:id/respond` ou por comentário no Issue vinculado depois do comentário de bloqueio. Ela exige motivo e conteúdo estruturado, nunca texto livre executado. A resposta gera um Trigger e um Run `human-response` com `previousRunId` apontando para o bloqueado. Repetir a mesma resposta com o sucessor ainda ativo devolve o mesmo Run. Uma resposta diferente nesse intervalo é recusada com `409`. Depois que o sucessor termina, uma nova resposta cria outro Run. Conteúdo que parece segredo é recusado com `400` e nenhum Run é criado. O Run bloqueado permanece intacto.

```json
{
  "reason": "Confirmar a regra de arredondamento",
  "content": {
    "decision": "usar duas casas decimais",
    "scope": "cálculo de frete"
  }
}
```

A Resposta humana usa o Contexto do Run disponível e a Linhagem do bloqueado. O Trigger de origem é registrado com a procedência da decisão humana.

## <a id="run-anterior"></a>Run anterior

Incluir o contexto completo de um Run anterior dentro do próximo criaria um pacote recursivo e exporia informação demais. O **Run anterior** é o resumo verificável incluído no Contexto do Run de um sucessor.

O resumo guarda identidade, tipo de Linhagem, desfecho, versão e checksum do contexto anterior, commit base, estados de entrega e limpeza e checksums dos artefatos verificados. Ele nunca inclui o contexto completo recursivo, transcrição ou raciocínio. O checksum do contexto anterior continua individualmente verificável na API e na CLI.

```json
{
  "runId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  "lineageKind": "human-response",
  "status": "blocked",
  "contextVersion": 1,
  "contextChecksum": "a7d3f0c2e1b4a9d8c7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4",
  "baseCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "deliveryState": "blocked",
  "cleanupState": "deferred",
  "artifactChecksums": [
    { "kind": "report", "checksum": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }
  ]
}
```

O Run anterior aparece no Contexto do Run de sucessores e é usado na [Recuperação](#recuperacao).

## <a id="recuperacao"></a>Recuperação

Uma queda do Orchestrator, do host ou do Runner deixa estado espalhado. Sem um procedimento determinístico, um Run pode ser marcado como sucesso ou ter limpeza concluída sem existir entrega. A **Recuperação** é a reconstrução do estado operacional a partir do Orchestrator, Git e artefatos persistidos após falha.

Reiniciar o Orchestrator com o mesmo PostgreSQL recompõe Runs, reservas, artefatos e eventos e registra `orchestrator.rehydrated`. Um Runner que retorna sem manifesto válido, raiz de runtime ou worktree de um Run ativo reconhece a perda do host. O Orchestrator reconcilia o Run como `failed` ou `blocked` com motivo de Recuperação, sem sucesso nem [Limpeza](#limpeza) falsos. O que existir é preservado na área de recuperação fora do checkout principal, com checksum por arquivo e um bundle Git para commits locais. Artefatos persistidos continuam recuperáveis pela API com checksum SHA-256 sem o Runner original. Runtime desconhecido é apenas listado.

```text
queda do host
  → host.lost + recovery.preserved
  → artefatos obrigatórios verificados no Orchestrator
  → run.reconciled: failed/blocked com motivo, runtime preservado
```

<details>
<summary>Detalhe: cópia de recuperação</summary>

A cópia fica em `<runtimeRoot>/recovery/<runId>/<relativePath>`, fora do checkout principal e da worktree, com `.factory-recovery.json`, checksum por arquivo e checksum agregado. O manifesto `ownership.json` registra a referência, o checksum, os arquivos, o motivo, a base e o bundle de commits locais quando existe. Referências fora da área de recuperação do Run, caminhos com `..` e checksums inválidos são recusados.

</details>

A Recuperação alimenta a [Prova de restauração de código](#prova-de-restauracao-de-codigo). Para operar retenção e recuperação, veja o [guia de retenção e limpeza](../guides/configurar-retencao-e-limpeza.md).

## <a id="prova-de-restauracao-de-codigo"></a>Prova de restauração de código

Presumir que uma cópia de recuperação pode ser restaurada não autoriza escrita. A **Prova de restauração de código** é o resultado verificado de que uma restauração reproduz o commit base e o conteúdo e checksum registrados da cópia de recuperação.

A prova só é `verified` quando todas as condições valem ao mesmo tempo. A referência e a observação existem e são bem formadas. O commit base reproduzido é igual ao esperado. Todos os arquivos registrados aparecem com o mesmo checksum e não há arquivo extra. O checksum agregado coincide. O bundle de commits locais, quando existe, tem o mesmo checksum. Restauração ausente, divergente, corrompida, incompleta ou de base diferente não gera prova e bloqueia a autorização de escrita. A restauração acontece fora do checkout principal e nunca altera a cópia de recuperação. A API pública expõe [`evaluateCodeRestoration`](../reference/core/context-recovery.md#evaluateCodeRestoration).

```text
referência: baseCommit + checksum agregado + arquivos (caminho, checksum, bytes) + bundle?
observação: presente + base materializada + mesmos arquivos/checksums + bundle?
base esperada = base da referência = base observada
→ verified; qualquer divergência → rejected com missing, corrupt, divergent, incomplete ou base-mismatch
```

O evento `restoration.verified` guarda status, motivos, base, checksums e contagem de arquivos, sem conteúdo de arquivo. A Prova de restauração de código é pré-requisito da autorização de escrita, nunca uma escalada de autonomia.

Ela prepara o terreno para a [Prova](#prova) de entrega e para a [Limpeza](#limpeza).

## <a id="prova-de-base-limpa"></a>Prova de base limpa

Um Run de escrita novo não tem trabalho anterior para restaurar. A **Prova de base limpa** substitui a [Prova de restauração de código](#prova-de-restauracao-de-codigo) quando a linhagem não mostra cópia de recuperação, execução inacabada nem reatribuição de órfão. O Runner atualiza a base no clone e declara commit e árvore. O Orchestrator confere e emite a prova antes de conceder um modelo. A worktree nasce nesse commit.

Com qualquer sinal de trabalho anterior, a prova de restauração continua obrigatória. A decisão está no [ADR 0078](../adr/0078-prova-de-base-limpa.md). A API pública expõe [`resolveWriteOrigin`](../reference/core/context-recovery.md#resolveWriteOrigin).

## <a id="prova"></a>Prova

Uma entrega ou revisão feita sobre uma base antiga continua parecendo válida depois que a composição muda. Uma **Prova** é o registro determinístico de entrega, verificação, revisão ou validação vinculado a `baseRef`, `baseCommit` e `evaluatedCommit`.

Os tipos de Prova são `delivery`, `verification`, `review` e `validation`. A Prova fica obsoleta quando a base do projeto avança ou diverge, com motivo e evento, e exige nova execução ou [Rework](delivery.md#rework). O commit avaliado diferente do esperado também invalida a leitura. A API pública expõe [`compareProofToBase`](../reference/core/context-recovery.md#compareProofToBase).

```ts
import { compareProofToBase } from "@software-factory/core";

const comparison = compareProofToBase(
  {
    baseRef: "refs/remotes/origin/dev",
    baseCommit: "a".repeat(40),
  },
  {
    ref: "refs/remotes/origin/dev",
    commit: "b".repeat(40),
  },
);
console.log(comparison.validity, comparison.reasons);
```

<details>
<summary>Detalhe: prontidão de Provas</summary>

A prontidão para aceite exige Provas `delivery`, `verification` e `review`. A prontidão para integração segue a regra de [Entrega integrada](delivery.md#entrega-integrada). Prova obsoleta ou de commit divergente bloqueia. A decisão também bloqueia quando a base não pode ser observada na hora. Prova de revisão obsoleta ou revisão com achados exige [Rework](delivery.md#rework); as demais recusas exigem nova execução.

</details>

A Prova depende da [Base do projeto](#base-do-projeto) observada. Ela fundamenta a [Entrega integrada](delivery.md#entrega-integrada), a [Entrega aceita](delivery.md#entrega-aceita) e a [Entrega publicada](delivery.md#entrega-publicada).

## <a id="base-do-projeto"></a>Base do projeto

Uma referência presumida ou uma branch local mutável não permite saber contra qual composição o trabalho foi validado. A **Base do projeto** é o ref e o commit observados pelo Orchestrator para a branch base configurada do projeto, por exemplo `refs/remotes/origin/dev`.

O Orchestrator observa a base e registra o ref e o commit em `projects`. Quando a base avança, as Provas vinculadas à composição anterior ficam `stale` com motivo e eventos `proof.invalidated` e `project.base-advanced`. O avanço também dispara uma nova [Task Integration validation](#task-integration-validation) para candidatos com revisão aprovada.

```json
{
  "ref": "refs/remotes/origin/dev",
  "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

A Base do projeto dá sentido à validade das [Provas](#prova). Ela aproxima a entrega da integração autorizada.

## <a id="task-integration-validation"></a>Task Integration validation

Um commit aprovado contra uma base antiga pode conflitar com a base atual. A **Task Integration validation** é a Task de leitura disparada por candidato aprovado ou avanço de `dev` que valida em worktree isolada a composição entre o commit aprovado e a base atual.

A Task registra o artefato `integration-validation` vinculado a `baseRef`, `baseCommit` e `evaluatedCommit`, com veredito `valid` ou `conflict`, arquivos em conflito, árvore composta e evidências checksumadas. Em conflito ou divergência, a validação anterior é invalidada e o ciclo exige nova validação ou [Rework](delivery.md#rework). A validação não executa comandos no checkout principal e não cria a Prova `validation` quando há conflito. A API pública expõe [`validateIntegrationValidationArtifact`](../reference/core/policy-delivery.md#validateIntegrationValidationArtifact).

```json
{
  "version": 1,
  "verdict": "conflict",
  "baseRef": "refs/remotes/origin/dev",
  "baseCommit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "evaluatedCommit": "cccccccccccccccccccccccccccccccccccccccc",
  "conflictFiles": ["src/pedido.ts"],
  "composedTree": null,
  "alreadyIntegrated": false,
  "evidence": [
    { "kind": "report", "checksum": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", "bytes": 512 }
  ]
}
```

A validação atual é requisito da [Entrega integrada](delivery.md#entrega-integrada) em `dev`. Ela reaproveita a [Base do projeto](#base-do-projeto) e as [Provas](#prova).

## <a id="limpeza"></a>Limpeza

Caches, bancos temporários e worktrees se acumulam e esgotam o disco. Remover o que não se conhece ou o que ainda tem consumidor destrói trabalho. A **Limpeza** é a remoção ou o encerramento de recursos que a IntraCode criou e pode provar que estão sem consumidores.

A Limpeza exige propriedade comprovada, zero consumidores ativos e trabalho preservado sem alterações locais não persistidas, ou seja, uma [Entrega persistida](delivery.md#entrega-persistida). Ela cobre worktrees, diretórios temporários, caches, bancos temporários, processos e descendentes, navegadores e serviços locais. Recursos desconhecidos são apenas listados e ficam intactos. Trabalho não persistido vai para a área de [Recuperação](#recuperacao) e bloqueia o descarte. A Limpeza é idempotente e retoma manifestos válidos após queda sem duplicar desfechos. A API pública expõe [`evaluateCleanup`](../reference/core/context-recovery.md#evaluateCleanup).

```ts
import { evaluateCleanup } from "@software-factory/core";

const decision = evaluateCleanup(
  {
    path: "runs/3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f/worktree",
    runId: "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
    owner: "factory",
    kind: "worktree",
    activeConsumers: 0,
  },
  {
    artifactPersisted: true,
    changesPresent: true,
    commitPersisted: false,
    bundlePersisted: false,
  },
);
console.log(decision.allowed, decision.reasons);
```

<details>
<summary>Detalhe: gatilhos e provas de Limpeza</summary>

A Limpeza ocorre no fim do Run, periodicamente e sob pressão de disco. No fim do Run, recursos do próprio Run saem após a [Entrega persistida](delivery.md#entrega-persistida), sem esperar TTL. Na varredura periódica e sob pressão, o recurso só é elegível se expirou pelo TTL do seu tipo ou, para cache, se está no excedente do orçamento. [Expiração](#expiracao) e orçamento nunca substituem propriedade, ausência de consumidores e trabalho preservado. O evento de limpeza é idempotente no Orchestrator.

</details>

Para operar retenção e limpeza, veja o [guia de retenção e limpeza](../guides/configurar-retencao-e-limpeza.md). A elegibilidade por idade vem da [Expiração](#expiracao) e do [Orçamento de cache](#orcamento-de-cache).

## <a id="expiracao"></a>Expiração

Sem um critério de idade, recursos adiados permanecem para sempre. A **Expiração** é a condição de um recurso cuja idade supera o TTL do seu tipo.

A Expiração apenas torna o recurso elegível para avaliação de Limpeza. Ela nunca autoriza descarte sozinha. O TTL é configurável por tipo: worktree 24 horas, diretório temporário 24 horas, cache 7 dias, banco temporário 24 horas, processo 1 hora, navegador 24 horas e serviço local 24 horas. A API pública expõe [`resourceExpiry`](../reference/core/policy-delivery.md#resourceExpiry).

```json
{
  "kind": "cache",
  "ageSeconds": 691200,
  "ttlSeconds": 604800,
  "expired": true
}
```

<details>
<summary>Detalhe: configuração de TTL</summary>

Cada tipo tem uma variável de ambiente própria, como `FACTORY_TTL_WORKTREE_SECONDS` e `FACTORY_TTL_CACHE_SECONDS`. Valor ausente ou inválido usa o padrão. A Expiração é uma condição necessária, não suficiente: a [Limpeza](#limpeza) ainda exige propriedade, zero consumidores e entrega preservada.

</details>

A Expiração habilita a avaliação da [Limpeza](#limpeza) e trabalha junto com o [Orçamento de cache](#orcamento-de-cache).

## <a id="orcamento-de-cache"></a>Orçamento de cache

Caches regeneráveis crescem sem limite quando ninguém controla o total. O **Orçamento de cache** é o limite de bytes aproximados de caches por Runner ou projeto.

O orçamento padrão é de 1 GiB (`cacheBudgetBytes`) e pode ter override por projeto (`cacheBudgetBytesByProject`). O excedente aparece como pendência até poder ser limpo com as mesmas provas da [Limpeza](#limpeza). A avaliação agrupa caches próprios por projeto, soma os bytes aproximados e seleciona do mais antigo para o mais novo até voltar ao orçamento. A API pública expõe [`evaluateCacheBudget`](../reference/core/policy-delivery.md#evaluateCacheBudget).

```json
{
  "totalBytes": 1610612736,
  "budgetBytes": 1073741824,
  "excessBytes": 536870912,
  "overBudget": true
}
```

<details>
<summary>Detalhe: cache excedente e pendências</summary>

O excedente é calculado por projeto. O orçamento do projeto substitui o orçamento do Runner para aquele projeto. Um cache excedente só é limpo fora de uso e depois de uma [Entrega persistida](delivery.md#entrega-persistida); caso contrário continua pendente e o excedente reaparece no resumo de pendências. O cache do Run que termina também é removido fora de uso depois da Entrega persistida.

</details>

O Orçamento de cache completa o ciclo de [Limpeza](#limpeza) e fecha a página de contexto e recuperação.

## <a id="orcamento-de-contexto"></a>Orçamento de contexto

Contexto demais custa tokens e esconde o que importa. O **Orçamento de contexto** limita quantos tokens estimados o Harness recebe, organizados em seis camadas, das regras estáveis à evidência específica.

Texto repetido é enviado uma vez. Evidência que não cabe vira arquivos que o agente abre se precisar. O contrato de trabalho nunca é cortado: se não couber, o Run termina `blocked` com o motivo `context-over-budget`. O **Checkpoint** do [Run anterior](#run-anterior) entra como evidência, para que uma nova execução continue sem a conversa antiga. A API pública expõe [`planContext`](../reference/core/agent-context.md#planContext).

```json
{
  "budgetTokens": 24000,
  "estimatedTokens": 5230,
  "layers": { "rules": 45, "role": 88, "project": 27, "contract": 940, "evidence": 4130, "on-demand": 0 },
  "deduplicated": [],
  "paged": ["relatorio-anterior"]
}
```

## <a id="skill"></a>Skill

Uma **Skill** é um roteiro que o agente carrega quando a tarefa pede, em vez de ficar sempre no prompt. Ela mora no repositório do projeto, em `.opencode/skills/<id>/SKILL.md`, no formato nativo do OpenCode.

```text
---
name: conferir-frete
description: Use ao mudar o cálculo do frete ou o resumo do pedido.
metadata:
  version: "1.0.0"
---

Confira o valor no resumo e no comprovante.
```

O agente só carrega o que o projeto liberou:

```json
{ "skills": [{ "id": "conferir-frete", "tasks": ["implement", "rework"] }] }
```

O Runner lê a skill do commit base. Uma entrega que muda a skill não a usa no próprio Run nem na própria revisão. Skill liberada que falta ou não passa no gate de qualidade encerra o Run como `blocked`. Cada Run registra `id`, versão e checksum do que podia carregar. O contrato é [`SkillRule`](../reference/core/agent-context.md#SkillRule); a decisão está no [ADR 0091](../adr/0091-skills-do-projeto.md).
