# Triggers, filas e manutenção

## <a id="triggers-github"></a>Triggers do GitHub

Ler Issues do GitHub de forma ingênua reprocessa o mesmo evento e cria Runs duplicados. Também obedece rótulos ou comandos que o projeto não autorizou. Um **Trigger do GitHub** é o evento observado por polling atrás de um adapter substituível, com identidade estável e vínculo Issue → Run.

O projeto guarda em `projects.github` o repositório, os rótulos e comandos permitidos e o mapeamento de cada token para uma Task. Rótulo ou comando fora das listas permitidas, sem mapeamento válido ou em Issue fechada é ignorado com motivo, sem criar Trigger nem Run. Comando e resposta humana só são aceitos de um login em `authorizedAuthors` ou, sem essa lista, com permissão de escrita confirmada no repositório; autor recusado ou não confirmado gera `trigger.ignored` com o motivo. Cada evento observado tem identidade estável `repositorio#numero:evento:digest`, onde o digest resume o estado observado da Issue e o rótulo ou comando. Reprocessar a mesma identidade não cria outro Run; registra `trigger.deduplicated` e aponta o Run existente.

Um comando ou rótulo vale para o texto que a Issue tinha naquele momento e inicia um único Run. Se alguém sem autorização mudar o título ou o corpo depois, a IntraCode recusa com `issue changed after the command by unauthorized author`. Leia o texto novo e repita o comando, ou remova e aplique o rótulo de novo.

Comentários gerados pela própria IntraCode usam o marcador `<!-- software-factory:` e são ignorados. A API pública expõe o contrato [`GitHubAdapter`](../reference/github.md#GitHubAdapter).

```json
{
  "identity": "acme/exemplo#42:labeled:9f2c8a",
  "task": "implement",
  "issue": { "repository": "acme/exemplo", "number": 42 },
  "runId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f"
}
```

O polling de fundo só é ativado por `FACTORY_GITHUB_POLL_MS`. `POST /api/github/poll` e `sf github poll` executam o mesmo caminho sob demanda. Eventos não guardam corpo da Issue, tokens, headers nem credenciais.

O Trigger do GitHub inicia Runs de qualquer Task configurada e alimenta a [Decomposição](#decomposicao). A [Origem e linhagem de Trigger/Run](#origem-e-linhagem-de-trigger) é registrada para auditoria.

## <a id="decomposicao"></a>Decomposição

Um Issue amplo não cabe em um Run sem recortes, dependências e critérios de prontidão. A **Decomposição** é a Task Decompose que recebe o Issue amplo e produz recortes verificáveis.

A Task exige do Harness um JSON com `slices` e valida o plano. Cada recorte tem chave única e estável, título, descrição, dependências por chave conhecidas, sem ciclo, e pelo menos um critério de prontidão. O artefato `decomposition` é persistido com checksum; os recortes ficam vinculados à Issue e aos Runs Implement. A publicação no GitHub é opcional por projeto: `none`, `comment` ou `sub-issues`. Saída inválida registra `decomposition.invalid` e encerra o Run como `failed`, sem recortes persistidos. A API pública expõe [`validateDecompositionPlan`](../reference/core/missions-lineage.md#validateDecompositionPlan).

```json
{
  "version": 1,
  "slices": [
    {
      "key": "schema",
      "title": "Ajustar schema",
      "description": "Adicionar campo e migração.",
      "dependencies": [],
      "readinessCriteria": ["migração aplica em banco limpo"]
    },
    {
      "key": "api",
      "title": "Expor campo na API",
      "description": "Incluir campo na resposta.",
      "dependencies": ["schema"],
      "readinessCriteria": ["teste de contrato passa"]
    }
  ]
}
```

<details>
<summary>Detalhe: publicação e vínculo de recortes</summary>

Com `comment`, o Orchestrator publica um comentário estruturado no Issue de origem. Com `sub-issues`, cria uma sub-Issue por recorte com `Part of`, dependências e critérios de prontidão e a vincula à Issue de origem. Cada recorte guarda a Issue criada e o instante do vínculo, permitindo retomar publicação parcial sem duplicar sub-Issues. Runs criados em uma sub-Issue registrada resolvem o vínculo com o recorte automaticamente. O vínculo aparece em `GET /api/slices`, `run show`, `run create --slice` e no painel.

</details>

A Decomposição transforma um Issue amplo em candidatos a Implement. Os recortes alimentam o [Regime de fila](#regime-de-fila) e reaproveitam a origem do [Trigger do GitHub](#triggers-github).

## <a id="dependencia"></a>Dependência

Uma fila que só conhece prioridade oferece trabalho cujo pré-requisito ainda não existe na base. Uma **Dependência** diz que um recorte, uma Issue ou um Run só começa depois que outro termina.

As dependências vêm do plano de [Decomposição](#decomposicao), da operação `set-work-dependency` e das linhas `Blocked by: #1` de Issues abertas. Um ciclo é recusado na escrita. O bloqueio termina quando a entrega é integrada, quando o GitHub mostra a Issue fechada como concluída ou quando uma pessoa registra `set-work-completion`; um Implement bem-sucedido ainda em revisão não libera nada.

Implement com bloqueio aberto espera na fila sem segurar os demais. Com a mesma prioridade, sai primeiro o trabalho do **caminho crítico**, a maior cadeia ainda aberta. Recortes que declaram `paths` em comum não ficam em andamento juntos. A API pública expõe [`analyzeWorkGraph`](../reference/core/work-graph.md#analyzeWorkGraph).

```text
sf graph --project exemplo
elegível      slice:0b0e…  S1: contrato da API · issue:acme/exemplo#51  libera:2
bloqueado     slice:7c1a…  S2: tela de clientes  espera:slice:0b0e…  libera:1
Caminho crítico: slice:0b0e… → slice:7c1a…
```

## <a id="regime-de-fila"></a>Regime de fila

Novas implementações continuam entrando enquanto revisões e integrações se acumulam. A fila de saída sufoca entregas já produzidas. O **Regime de fila** é o estado persistido por projeto (`open` ou `paused`) que resume a fila ativa de revisão e integração contra o limiar configurado.

A fila de revisão e integração soma Runs ativos das Tasks `automated-review`, `rework` e `integration-validation`. O limiar é `reviewQueueThreshold`, com padrão 2. O modo explícito é `implementationPauseMode`: `auto`, `paused` ou `active`. Em `paused`, novas Tasks de escrita equivalentes a Implement (`implement`, `ratchet`) são bloqueadas na admissão com motivo, enquanto revisão, Rework e validação de integração continuam elegíveis. A contagem e o regime ficam em `run_queues` e `queue_regimes`, recalculados na mesma transação das mutações relevantes. Cada transição emite `queue.regime-changed`. A API pública expõe [`evaluateQueueRegime`](../reference/core/admission.md#evaluateQueueRegime).

```ts
import { evaluateQueueRegime } from "@software-factory/core";

const regime = evaluateQueueRegime({
  policy: { reviewQueueThreshold: 2, implementationPauseMode: "auto" },
  counts: [
    { task: "automated-review", status: "running", count: 2 },
    { task: "rework", status: "queued", count: 1 },
  ],
});
console.log(regime.regime, regime.reviewQueueLength, regime.pausedTasks);
```

<details>
<summary>Detalhe: bloqueio na admissão e tarefas pausadas</summary>

A pausa por limiar acontece quando a fila ativa excede o limiar (`length > threshold`). O bloqueio ocorre já no intake, em `POST /api/runs`, na aceitação de Trigger e em Retry ou Resposta humana. O Run nasce `blocked` com `result.reason: "implementation-paused"`, sem Oferta, Reserva de capacidade, runtime, worktree ou processo. O claim repete a checagem como defesa contra Runs enfileirados antes da mudança. O bloqueio de política não é classificado como regressão funcional. `rework` nunca é pausado porque corrige achados da revisão.

</details>

O Regime de fila é alterado pela [Pausa e retomada](#pausa-e-retomada) e aparece na [Central de decisões](delivery.md#central-de-decisoes). Ele protege a vazão de revisão e integração.

## <a id="pausa-e-retomada"></a>Pausa e retomada

Uma pausa pedida no meio de um incidente precisa de motivo, confirmação e persistência. Ela não pode ser um ajuste silencioso na memória. **Pausa e retomada** são as operações estruturadas explícitas que alteram o [Regime de fila](#regime-de-fila) de um projeto.

As operações `pause-implementations` e `resume-implementations` exigem autonomia nível 2 na natureza `control`, confirmação humana estruturada e motivo obrigatório. Elas persistem o motivo sanitizado em `implementationPauseReason`, recalculam o regime e gravam a transição `queue.regime-changed` e a auditoria na mesma transação. Durante a pausa, Implement e Ratchet nascem bloqueados sem Oferta, Reserva de capacidade, runtime, worktree ou processo. Automated review, Rework, Integration validation e leitura continuam elegíveis. A retomada grava `implementationPauseMode: "active"` e reabre a admissão normal independentemente do tamanho da fila.

```json
{
  "kind": "pause-implementations",
  "input": { "reason": "Fila de revisão acima do limiar durante incidente" },
  "confirmation": { "confirmed": true, "by": "operador" },
  "decision": "accepted",
  "result": { "status": "paused", "projectId": "exemplo" }
}
```

A pausa e a retomada usam a mesma camada de [Operação estruturada](delivery.md#operacao-estruturada) e [Autonomia](delivery.md#autonomia). O estado e o motivo sobrevivem ao reinício do Orchestrator.

## <a id="origem-e-linhagem-de-trigger"></a>Origem e linhagem de Trigger/Run

Sem saber de onde veio um Trigger ou Run, não há como auditar automação nem impedir que uma mudança na IntraCode dispare outra em cadeia. **Origem e linhagem de Trigger/Run** é o registro versionado e sanitizado da procedência de um Trigger ou Run.

A origem pertence a `manual`, `github`, `human-decision` ou `automation` e guarda ator, superfície, operação, decisão, Run e Trigger de origem, repositório, Task e marca de automanutenção. A linhagem guarda a cadeia ordenada de nós de trigger e run, raiz, pai, profundidade, marca de automanutenção e `selfMaintenanceRunIds`. Ela é usada para auditar decisões humanas e automação e para recusar cadeias recursivas de [Automanutenção](delivery.md#automanutencao). Um novo Trigger de automanutenção derivado de Run que mudou a própria IntraCode ou de cadeia recursiva é recusado com motivo `recursive-self-maintenance-trigger`, sem criar Run nem runtime. A API pública expõe [`buildTriggerOrigin`](../reference/core/missions-lineage.md#buildTriggerOrigin) e [`buildTriggerLineage`](../reference/core/missions-lineage.md#buildTriggerLineage).

```json
{
  "version": 1,
  "origin": {
    "kind": "human-decision",
    "source": "blocked-run-response",
    "operationId": "operation:op-1",
    "sourceRunId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f"
  },
  "lineage": {
    "depth": 1,
    "rootRunId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
    "selfMaintenance": false,
    "selfMaintenanceRunIds": []
  }
}
```

<details>
<summary>Detalhe: recusa e auditoria da recursão</summary>

A recusa vale para Triggers manuais derivados, respostas humanas, retry e intake GitHub de resposta. O evento `trigger.rejected` registra origem, linhagem, motivo e resultado, sem segredos nem raciocínio privado. Trabalho manual novo na IntraCode continua permitido quando não deriva de um Run de automanutenção. Revisão automatizada, Rework e validação de integração do mesmo ciclo continuam sendo agendados normalmente. A recusa não cria Run, Trigger nem runtime.

</details>

A Origem e linhagem sustenta a auditoria da [Automanutenção](delivery.md#automanutencao) e o ciclo das propostas. Ela também aparece em `triggers`, `run show` e no painel.

## <a id="orcamento-e-capacidade-de-manutencao"></a>Orçamento e capacidade de manutenção

Se Retro e Ratchet usam o mesmo orçamento e a mesma concorrência da operação principal, a manutenção compete com entregas e pode crescer sem limite. **Orçamento e capacidade de manutenção** são os limites dedicados por projeto às Tasks `retro` e `ratchet`.

O orçamento dedicado usa o escopo `maintenance` e fica separado do orçamento da operação principal. A capacidade dedicada limita o máximo de Runs de manutenção ativos no projeto. Esgotados ou não configurados, os limites bloqueiam o início do Run com motivo registrado, sem criar Oferta, Reserva de capacidade, runtime, worktree ou processo, e sem consumir orçamento ou concorrência da operação principal. A API pública expõe [`evaluateMaintenanceAdmission`](../reference/core/operations.md#evaluateMaintenanceAdmission) e [`validateMaintenanceLimitsInput`](../reference/core/operations.md#validateMaintenanceLimitsInput).

```json
{
  "projectId": "exemplo",
  "budget": { "limitUsd": 5, "reservedUsd": 0, "remainingUsd": 5 },
  "capacity": { "maxConcurrentRuns": 1, "activeRuns": 0 },
  "allowed": true,
  "reason": "allowed"
}
```

<details>
<summary>Detalhe: motivos de bloqueio e isolamento</summary>

Os motivos são `maintenance-budget-unconfigured`, `maintenance-budget-exhausted`, `maintenance-budget-insufficient`, `maintenance-capacity-unconfigured` e `maintenance-capacity-exhausted`. O orçamento dedicado reutiliza as tabelas de orçamento com escopo `maintenance` e `scope_id` igual ao projeto. A capacidade fica em `maintenance_capacity_limits` e conta Runs `retro` e `ratchet` atribuídos ou executando. Runs de manutenção nunca debitam orçamento `run`, `project` ou `mission`. Os eventos `maintenance.configured` e `maintenance.blocked` não guardam segredos.

</details>

Os limites de **Orçamento e capacidade de manutenção** usam o [Orçamento](cost-and-metrics.md#orcamento) em escopo dedicado. Eles limitam o [Item de dívida delimitado](#item-de-divida-delimitado), a [Task Ratchet](#task-ratchet) e a [Proposta Retro](#proposta-retro).

## <a id="item-de-divida-delimitado"></a>Item de dívida delimitado

Dívida técnica sem escopo vira refatoração ampla, sem evidência e impossível de revisar. Um **Item de dívida delimitado** é o registro versionado por projeto que define o escopo permitido para a [Task Ratchet](#task-ratchet).

O item tem chave, título, descrição, área, caminhos permitidos, evidência, prioridade e limites de arquivos e linhas. A evidência é obrigatória. A seleção grava o escopo e a evidência em um artefato `ratchet-selection` com checksum. O escopo efetivo é o mínimo entre a configuração do projeto e os limites do item. O PR resultante não pode exceder arquivos, linhas ou caminhos do escopo. A API pública expõe [`validateRatchetDebtItemInput`](../reference/core/retro-ratchet.md#validateRatchetDebtItemInput) e [`RatchetDebtItemDraft`](../reference/core/retro-ratchet.md#RatchetDebtItemDraft).

```json
{
  "key": "split-billing-parser",
  "title": "Separar parser de cobrança",
  "description": "Extrair a função de parsing para um módulo próprio.",
  "area": "billing",
  "paths": ["src/billing/"],
  "evidence": ["função com 180 linhas e três responsabilidades"],
  "priority": 10,
  "maxFiles": 2,
  "maxChangedLines": 80
}
```

<details>
<summary>Detalhe: status e limites do item</summary>

O item começa `open` e pode ficar `selected`, `completed` ou `deferred`. A seleção escolhe deterministicamente um único item `open` por prioridade decrescente, criação mais antiga e chave. O cadastro emite `ratchet.debt-registered`. Sem item disponível, o relógio registra `ratchet.skipped` sem criar Run. Os limites padrão são 5 arquivos e 200 linhas alteradas, ajustáveis por projeto e por item.

</details>

O Item de dívida delimitado é selecionado pela [Task Ratchet](#task-ratchet). Ele não cria trabalho por si só.

## <a id="task-ratchet"></a>Task Ratchet

Manutenção contínua não pode depender de alguém lembrar do backlog nem gerar PRs grandes fora do contrato normal. A **Task Ratchet** é a execução `ratchet` disparada por relógio ou política dentro dos limites dedicados de manutenção.

O Orchestrator escolhe um [Item de dívida delimitado](#item-de-divida-delimitado), grava a seleção, o escopo, a evidência e o artefato `ratchet-selection` e cria o Run `ratchet`. O Runner executa a mudança delimitada pelo contrato normal de autorização e [Contrato de entrega de código](delivery.md#contrato-de-entrega-de-codigo). Runner, publicação e persistência recusam diferenciais acima dos limites de arquivos ou linhas ou fora dos caminhos do escopo. O PR pequeno segue a [Publicação de código](delivery.md#publicacao-de-codigo) e a [Revisão independente](delivery.md#revisao-independente) como qualquer entrega de escrita. A integração em `dev` usa a operação estruturada *authorize-integration* nível 3 ou superior, com prova de revisão aprovada e validação atuais. A API pública expõe [`evaluateRatchetSmallPr`](../reference/core/retro-ratchet.md#evaluateRatchetSmallPr).

```ts
import { evaluateRatchetSmallPr } from "@software-factory/core";

const diff = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1 +1,2 @@
 const a = 1;
+const b = 2;`;

const check = evaluateRatchetSmallPr({
  diff,
  maxFiles: 5,
  maxChangedLines: 200,
  allowedPaths: ["src/"],
});
console.log(check.ok, check.stats.changedLines);
```

<details>
<summary>Detalhe: relógio, recusa e integração</summary>

O relógio roda a cada `FACTORY_RATCHET_TICK_MS` e só considera projetos habilitados e devidos. `POST /api/maintenance/ratchet/tick` e `POST /api/maintenance/ratchet/trigger` usam o mesmo caminho. Orçamento ou capacidade dedicados esgotados ou não configurados bloqueiam com `ratchet.blocked` sem criar Run, Oferta, Reserva, runtime ou processo. O PR pequeno atravessa Revisão automatizada, Revisão independente e Integration validation pelos mesmos contratos. Abaixo do nível 3, a integração prepara o impedimento e não toca no remoto. A auditoria registra escopo, evidência, decisão e resultado sem segredos.

</details>

A Task Ratchet depende do [Item de dívida delimitado](#item-de-divida-delimitado) e do [Orçamento e capacidade de manutenção](#orcamento-e-capacidade-de-manutencao). Ela transforma dívida delimitada em PR pequeno verificável.

## <a id="proposta-retro"></a>Proposta Retro

Retrospectivas dependem da memória da equipe e podem virar sugestão executável sem evidência. Uma **Proposta Retro** é a proposta sanitizada e versionada produzida pela Task Retro a partir de uma amostra configurável de PRs integrados ou de um período definido.

O alvo sai de uma **Repetição**: a mesma causa de falha, bloqueio ou recusa em pelo menos três Runs da mesma Task no período, entregues ou não. A mais frequente define o problema, e a meta é reduzir a taxa dela à metade. Sem repetição, vale o custo por Entrega aceita. A decisão está no [ADR 0092](../adr/0092-retro-pela-causa-repetida.md).

A proposta contém problema, evidência, hipótese, métrica esperada, custo estimado, escopo sugerido, origem auditada e artefatos com checksum. A coleta usa apenas estado estruturado, métricas e evidências persistidas, nunca prompt, erro ou conversa do Harness. A métrica esperada referencia uma definição versionada, como `cost-per-accepted-delivery` v1, com baseline e alvo. A proposta fica `pending` de decisão humana e nunca cria Trigger nem Run automaticamente. O orçamento e a capacidade dedicados esgotados ou não configurados bloqueiam com `retro.blocked`, sem proposta nem Run. A API pública expõe [`buildRetroProposal`](../reference/core/retro-ratchet.md#buildRetroProposal) e [`validateRetroProposal`](../reference/core/retro-ratchet.md#validateRetroProposal).

```json
{
  "contractVersion": 1,
  "status": "pending",
  "requiresHumanDecision": true,
  "authorizesEffect": false,
  "problem": "Retrabalho por tentativas falhas em Implement.",
  "hypothesis": "Ajustar o critério de esforço reduz tentativas.",
  "expectedMetric": {
    "definitionId": "cost-per-accepted-delivery",
    "definitionVersion": 1,
    "definitionHash": "a7d3f0c2e1b4a9d8c7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4",
    "metric": "costPerAcceptedDeliveryUsd",
    "baseline": 2.1,
    "target": 1.89,
    "unit": "usd",
    "description": "Custo por Entrega aceita no projeto."
  },
  "estimatedCostUsd": 0.8,
  "suggestedScope": {
    "summary": "Ajustar a regra de classificação de esforço.",
    "tasks": ["implement"],
    "maxRuns": 1,
    "estimatedDeliveries": 1
  }
}
```

<details>
<summary>Detalhe: amostra, período e artefatos</summary>

A configuração aceita `{ kind: "sample", sampleSize }` com tamanho padrão 5 e máximo 50, ou `{ kind: "period", since, until }` com timestamps ISO ordenados. Só entregas com `integration.granted` são elegíveis. A amostra escolhe as mais recentes por data de integração; o período filtra pelo intervalo inclusivo. Evidências incluem entregas integradas, provas e artefatos com checksums e nunca conteúdo de artefato. [`validateRetroProposal`](../reference/core/retro-ratchet.md#validateRetroProposal) exige `requiresHumanDecision: true`, `authorizesEffect: false`, ausência de chaves de conversa, prompt, erro, raciocínio privado e segredos. A proposta aparece na central de decisões, na API, na CLI e no painel.

</details>

<a id="repeticao"></a>Quando a mesma causa atinge 3 ou mais Runs da mesma Task no período, a proposta parte dela: nomeia a causa, lista os Runs e mede a taxa. Runs que não entregaram também contam. Veja [`findRecurrences`](../reference/core/retro-ratchet.md#findRecurrences) e o [ADR 0092](../adr/0092-retro-pela-causa-repetida.md).

A Proposta Retro depende do [Orçamento e capacidade de manutenção](#orcamento-e-capacidade-de-manutencao) e das métricas versionadas. Ela só ganha efeito pela [Decisão de proposta Retro](#decisao-de-proposta-retro).

## <a id="decisao-de-proposta-retro"></a>Decisão de proposta Retro

Uma proposta não pode virar trabalho só porque foi aceita por um modelo ou porque ficou pendente. A **Decisão de proposta Retro** é a operação estruturada humana única que aceita, rejeita ou arquiva uma Proposta Retro com motivo sanitizado.

A operação `decide-retro-proposal` exige autonomia nível 2 na natureza `control` e motivo obrigatório. A própria decisão humana explícita é a confirmação. Somente o aceite explícito materializa, na mesma transação, um Trigger `manual` e um Run vinculados à proposta. Rejeição e arquivamento registram motivo, removem a proposta da fila de pendências e não criam trabalho. Recomendação de modelo e conteúdo da proposta nunca autorizam efeito. A API pública expõe [`evaluateRetroProposalDecision`](../reference/core/retro-ratchet.md#evaluateRetroProposalDecision) e [`validateRetroProposalDecisionInput`](../reference/core/retro-ratchet.md#validateRetroProposalDecisionInput).

```json
{
  "proposalId": "retro-001",
  "decision": "accept",
  "reason": "Hipótese alinhada à métrica de custo.",
  "materializedWork": true,
  "triggerId": "trigger-001",
  "runId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f"
}
```

<details>
<summary>Detalhe: efeito somente no aceite humano</summary>

Aceite cria Trigger com origem `human-decision`, identidade estável `retro-proposal:<id>` e Run vinculado à proposta, sujeito à classificação, à autonomia e ao regime de pausa de Implement. Rejeição e arquivamento mudam o status para `rejected` ou `archived` e removem a pendência. Proposta já decidida ou adulterada para autorizar efeito é recusada com motivo. A auditoria em `operations` e `retro.proposal-decided` guarda entrada, ator, políticas, decisão e resultado sem segredos nem raciocínio privado. Recomendação recebida fica separada e é ignorada pela decisão de domínio.

</details>

A Decisão de proposta Retro usa a [Proposta Retro](#proposta-retro), a [Operação estruturada](delivery.md#operacao-estruturada) e a [Origem e linhagem de Trigger/Run](#origem-e-linhagem-de-trigger). Para operar o ciclo, veja o [guia de Retro e Ratchet](../guides/operar-retro-e-ratchet.md).
