# Capacidade e admissão

## <a id="estagio-de-capacidade"></a>Estágio de capacidade

Um Runner saudável hoje pode estar sob pressão de disco, memória ou dependência degradada. Aceitar trabalho novo nesse momento piora a fila e esgota o host. O **Estágio de capacidade** é a classificação determinística de um Runner calculada pelo Orchestrator a partir de métricas, política, margens e saúde de dependências.

O estágio pertence ao conjunto `normal`, `attention`, `pressure`, `critical`, `emergency` ou `recovery`. Ele ajusta a concorrência efetiva e as margens de cada estágio. Em `emergency`, novas Tasks são bloqueadas com motivo. A saída de `emergency` leva a `recovery`, e `recovery` exige verificação explícita para voltar a `normal`. O Orchestrator é a autoridade do estágio; o estágio enviado pelo Runner é sobrescrito. A API pública expõe [`evaluateCapacityStage`](../reference/core/lifecycle.md#evaluateCapacityStage).

```ts
import { DEFAULT_CAPACITY_POLICY, evaluateCapacityStage } from "@software-factory/core";

const assessment = evaluateCapacityStage({
  snapshot: {
    id: "runner-local",
    name: "Mac local",
    kind: "personal",
    host: "dev-host",
    workspaceRoot: "/tmp/factory-runner",
    totalDiskMb: 100_000,
    freeDiskMb: 4_000,
    totalMemoryMb: 16_000,
    availableMemoryMb: 12_000,
    cpuCount: 8,
    load1: 2,
    activeRuns: 1,
    measuredAt: new Date().toISOString(),
  },
  policy: DEFAULT_CAPACITY_POLICY,
});
console.log(assessment.stage, assessment.effectiveMaxConcurrentRuns);
```

<details>
<summary>Detalhe: fatores de concorrência e margem por estágio</summary>

| Estágio | Concorrência efetiva | Margem |
|---|---|---|
| `normal` | 100% | 1x |
| `attention` | 75% (mínimo 1) | 1,01x |
| `pressure` | 50% (mínimo 1) | 1,5x |
| `critical` | 25% (mínimo 1) | 2x |
| `recovery` | 25% (mínimo 1) | 1,5x |
| `emergency` | 0 (bloqueia novas Tasks) | 2x |

Dependência `unavailable` ou `degraded` eleva o estágio a `emergency`. Sinal obrigatório não medido (`cpu`, `load`, `memory`, `disk`) eleva a `critical`. Métricas são registradas em `capacity.stage-changed` quando o estágio muda.

</details>

O estágio alimenta a [Seleção de Runner](#selecao-de-runner) e a admissão do [Run](overview.md#run). Mudanças de estágio também orientam a classificação de [Falha de ambiente](decisions.md#falha-de-ambiente).

## <a id="selecao-de-runner"></a>Seleção de Runner

Com mais de um Runner, deixar o primeiro que consulta pegar qualquer Run desperdiça perfis e sobrecarrega máquinas. A **Seleção de Runner** escolhe deterministicamente o Runner elegível para um Run.

A seleção filtra candidatos por compatibilidade de Task, política do projeto (`allowedRunnerKinds`, `allowedRunnerProfiles`, `allowedSandboxes`), heartbeat saudável e ausência de reconciliação pendente. Entre os elegíveis, o desempate usa perfil preferido, folga de capacidade, heartbeat mais recente e identificador. Se ao menos um Runner saudável e compatível falhar por capacidade de host, o Run termina `blocked` com motivo de capacidade, sem runtime, worktree ou processo. Se a única recusa for concorrência do projeto, o Run permanece `queued`. Um Run sem Runner elegível também permanece `queued`, registra o motivo e não segura os Runs seguintes ([ordem da fila](../adr/0015-selecao-deterministica-e-reservas-de-capacidade.md#ordem-da-fila)). A API pública expõe [`selectRunnerForRun`](../reference/core/lifecycle.md#selectRunnerForRun).

```json
{
  "runnerId": "runner-local",
  "eligible": true,
  "selected": true,
  "fitRank": 0,
  "headroom": 0.42,
  "reasons": []
}
```

A seleção olha a folga depois do [Estágio de capacidade](#estagio-de-capacidade), das reservas pendentes e das margens. O resultado fica visível em `runs.selection` e em `run show`. Para configurar perfis e filtros, veja o [guia do projeto consumidor](../guides/configurar-projeto-consumidor.md).

O Runner escolhido recebe uma [Oferta](#oferta) antes de qualquer processo existir. A seleção não grava artefatos nem autoriza execução.

Um Run ativo em um Runner saturado pode mudar de Runner pelo [Fallback por saturação do Runner](decisions.md#fallback-por-saturacao-do-runner).

## <a id="sandbox"></a>Sandbox

O **Sandbox** é o lugar onde um Runner executa o que não é confiável: o Harness e os comandos de verificação do projeto. No modo `native`, padrão, eles rodam no host. No modo `docker`, cada comando roda em um contêiner novo, com os limites do Run e sem as credenciais da IntraCode.

A worktree fica no host e o Runner faz o commit e a entrega. Por isso, destruir o contêiner nunca descarta trabalho. Veja [como configurar](../guides/isolar-agentes-em-sandbox.md) e o [ADR 0088](../adr/0088-sandbox-por-comando.md).

## <a id="oferta"></a>Oferta

Atribuir um Run a um Runner lento ou desconectado segura capacidade sem nenhum processo começar. Uma **Oferta** é a proposta de atribuição de um Run a um Runner elegível, com lease de validade limitada, que só se torna execução após confirmação explícita do Runner.

A Oferta fixa Run, Runner, lease e validade. Enquanto está `offered`, ela pode ser confirmada apenas pelo Runner dono e dentro do lease. Sem confirmação, a Oferta expira, devolve o Run à fila e libera a vaga sem criar runtime, worktree ou processo. Confirmar uma Oferta já confirmada é idempotente. A API pública expõe [`evaluateOfferConfirmation`](../reference/core/lifecycle.md#evaluateOfferConfirmation).

```json
{
  "id": "offer-01",
  "runId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  "runnerId": "runner-local",
  "state": "offered",
  "leaseMs": 10000,
  "expiresAt": "2026-12-19T12:00:10.000Z"
}
```

<details>
<summary>Detalhe: estados da Oferta e eventos</summary>

A Oferta nasce `offered`. A confirmação a marca `confirmed`, ativa a [Reserva de capacidade](#reserva-de-capacidade) e muda o Run para `running`. A expiração a marca `expired` e registra `offer.expired`, `run.requeued` e `capacity.released` com razão `offer-expired`. Bloqueio ou cancelamento antes da confirmação marcam `released`. O lease padrão é de 10 segundos e é configurável por `FACTORY_OFFER_TTL_MS`.

</details>

Sem confirmação, a Oferta não cria processo nem worktree. A confirmação ativa a [Reserva de capacidade](#reserva-de-capacidade) e inicia o Run.

## <a id="reserva-de-capacidade"></a>Reserva de capacidade

Contar apenas processos ativos subestima a carga. Runs atribuídos ainda não executam, e um Run silencioso pode segurar a máquina para sempre. Uma **Reserva de capacidade** é a parcela da capacidade de um Runner comprometida com um Run, inclusive antes do consumo efetivo.

A Reserva fica pendente durante a Oferta e só é considerada efetiva após a confirmação. Ela tem TTL da política, renovado apenas por progresso confirmado do Run. Heartbeat comum, processo vivo e `activeRuns` não renovam a Reserva. Ao expirar, a Reserva perde autoridade e a reconciliação encerra o Run proprietário, preserva o trabalho e libera a capacidade para outro Run. A API pública expõe [`evaluateCapacityReservationRenewal`](../reference/core/admission.md#evaluateCapacityReservationRenewal).

```ts
import { evaluateCapacityReservationRenewal } from "@software-factory/core";

const renewal = evaluateCapacityReservationRenewal(
  {
    state: "active",
    expiresAt: "2026-12-19T12:01:00.000Z",
  },
  { now: "2026-12-19T12:00:30.000Z", progressConfirmed: false },
);
console.log(renewal.renewable, renewal.reason);
```

<details>
<summary>Detalhe: TTL, estados e progresso</summary>

A Reserva nasce `pending`, vira `active` na confirmação e termina `expired` ou `released`. O TTL padrão é de 60 segundos (`capacityReservationTtlMs`, entre 1 segundo e 24 horas). A renovação exige progresso confirmado por sequência monotônica nova, por progresso explícito no heartbeat ou por evento de execução confirmado. A preparação da worktree, as verificações, o envio de artefatos, a publicação e a limpeza também confirmam progresso, a finalização por até 10 minutos. A reserva expirada não autoriza status, artefatos, permit nem execução. O evento de perda e a reconciliação usam chaves idempotentes.

</details>

A admissão desconta Reservas pendentes e ativas. A Reserva também alimenta o [Fencing token](#fencing-token) e a [Reatribuição](#reatribuicao).

## <a id="reserva-de-recurso-compartilhado"></a>Reserva de recurso compartilhado

Dois Runs não podem usar ao mesmo tempo a mesma porta, banco ou migração. Um deles precisa esperar sem tocar no recurso. Uma **Reserva de recurso compartilhado** é a exclusividade temporária de admissão de um Run sobre uma chave opaca de recurso compartilhado.

A reserva tem TTL renovado apenas por progresso confirmado e é reconciliada quando expira. Ela impede admissão concorrente sobre a mesma chave, mas não concede propriedade nem autorização sobre o recurso subjacente. As chaves são visíveis na auditoria e não podem conter segredos ou credenciais. Exemplos de chave são `host:dev-host/port:5432`, `project:exemplo/migration:102` e `global:deploy-lock`. A API pública expõe [`normalizeSharedResources`](../reference/core/lifecycle.md#normalizeSharedResources).

```text
Run A declara host:dev-host/port:5432 → reserva ativa em host:dev-host/port:5432
Run B declara host:dev-host/port:5432 → conflito: Run B bloqueado sem runtime, worktree ou processo
Run A termina ou expira             → reserva liberada; Run B pode ser admitido
```

<details>
<summary>Detalhe: escopos e renovação</summary>

Chaves `host:` e `project:` carregam identidade explícita. Chaves com aparência de porta só são aceitas no escopo `host:`. O TTL padrão é de 10 minutos (`sharedResourceTtlMs`), com ajuste por escopo (`host`, `project`, `global`). Ele acompanha o timeout padrão do Harness, porque uma etapa longa do modelo não emite progresso. A reserva só é renovada por progresso real do Harness ou por progresso explícito no heartbeat com sequência nova. O TTL é diferente por escopo quando a política do projeto define `sharedResourceTtlByScopeMs`.

</details>

A reserva entra na admissão antes do claim. Ela não substitui a [Limpeza](context-and-recovery.md#limpeza), que nunca remove recurso compartilhado sem propriedade comprovada.

## <a id="fencing-token"></a>Fencing token

Um Runner que perdeu contato pode continuar enviando status, artefatos ou eventos depois que outro assumiu o Run. O **Fencing token** é a época monotônica por Run gravada em Ofertas, leases, Reservas de capacidade e reservas de recursos compartilhados.

Toda escrita aceita pelo Orchestrator exige o token vigente do detentor atual. Tokens antigos são rejeitados com resposta 409 e evento `fencing.rejected`, sem segredos. A escrita condicionada ao token no PostgreSQL decide corridas entre detentor antigo e novo. Cada nova Oferta incrementa o token do Run. A API pública expõe [`evaluateFencingToken`](../reference/core/lifecycle.md#evaluateFencingToken).

```ts
import { evaluateFencingToken } from "@software-factory/core";

const decision = evaluateFencingToken({
  currentToken: 4,
  presentedToken: 3,
});
if (!decision.accepted) {
  console.log(decision.reason, decision.presentedToken);
}
```

<details>
<summary>Detalhe: operações protegidas pelo token</summary>

Status, artefatos, eventos de execução, permit, progresso e progresso no heartbeat exigem o token vigente. O Runner persiste o token no manifesto e o envia em todas as escritas, inclusive na entrega e na [Limpeza](context-and-recovery.md#limpeza). O token é exposto em Run, Oferta, Reserva de capacidade e reserva compartilhada. A confirmação de Oferta de época antiga também é rejeitada como `stale-token`.

</details>

O token protege a autoridade de escrita do Run. Ele é renovado em época nova pela [Reatribuição](#reatribuicao).

## <a id="reatribuicao"></a>Reatribuição

Quando o Runner detentor some, bloquear sempre o Run desperdiça capacidade. Reexecutar em outro Runner pode perder trabalho local. A **Reatribuição** é a transferência de um Run com detentor perdido para outro Runner elegível quando a política do projeto permite, usando o [Contexto do Run](context-and-recovery.md#contexto-por-run) e as [Provas](context-and-recovery.md#prova).

A Reatribuição é opcional e desabilitada por padrão em `policy.reassignment` (`{ "enabled": true, "maxReassignments": 2 }`). A nova época de [Fencing token](#fencing-token) invalida o detentor antigo. Trabalho não persistido, limite atingido ou ausência de outro Runner elegível bloqueiam o Run para [Recuperação](context-and-recovery.md#recuperacao). A API pública expõe [`evaluateOrphanReassignment`](../reference/core/admission.md#evaluateOrphanReassignment).

```json
{
  "action": "block",
  "reason": "unpersisted-work",
  "error": "reassignment blocked: unpersisted local work; preserved for recovery"
}
```

<details>
<summary>Detalhe: quando a reatribuição é recusada</summary>

Um Run com [Entrega persistida](delivery.md#entrega-persistida) não é reatribuído. Relato de manifesto com worktree presente, cópia de recuperação, desfecho local ou fase além de `allocated`/`running` bloqueia a reatribuição. O detentor antigo continua fenced e recebe `fencing.rejected` em novas escritas. A linhagem de reatribuições fica em `runs.reassignments`, eventos `run.reassigned`/`run.reassignment_blocked` e `run show`.

</details>

A Reatribuição depende do [Contexto por Run](context-and-recovery.md#contexto-por-run) e das [Provas](context-and-recovery.md#prova). O próximo passo é entender como o contexto é montado e finalizado.

## <a id="estimativas-e-recalibracao"></a>Estimativas e recalibração

O pedido declarado de disco, memória e CPU quase nunca é o consumo real. Admitir com o número fixo gera imprecisão para mais ou para menos. As **Estimativas e recalibração** ajustam determinantemente o pedido de admissão por projeto e Task com o consumo real observado em Runs encerrados.

A estimativa usa a mediana da razão entre observado e solicitado nas últimas cinco amostras de cada dimensão (`diskMb`, `memoryMb` e `cpuCores`). O resultado é arredondado a três casas e tem piso `0.001`. Sem histórico válido, a estimativa é o próprio pedido com fatores `1`. A recalibração nunca afrouxa as margens da política. A API pública expõe [`recalibrateCapacityEstimate`](../reference/core/admission.md#recalibrateCapacityEstimate).

```json
{
  "requested": { "diskMb": 2048, "memoryMb": 1024, "cpuCores": 1 },
  "estimated": { "diskMb": 3072, "memoryMb": 1536, "cpuCores": 1.5 },
  "factors": { "diskMb": 1.5, "memoryMb": 1.5, "cpuCores": 1.5 },
  "sampleCount": 3,
  "source": "history"
}
```

<details>
<summary>Detalhe: observação do consumo real</summary>

O Runner mede o pico de disco do runtime, o pico de RSS do grupo de processos e o tempo de CPU do grupo dividido pelo tempo decorrido. O Orchestrator grava uma amostra por Run terminal em `capacity_observations`, de forma idempotente por `run_id`, e emite `capacity.observed`. A estimativa e o histórico que a justificaram aparecem em `runs.selection` e em `run show`. Para configurar o projeto e os Runners, veja o [guia do projeto consumidor](../guides/configurar-projeto-consumidor.md).

</details>

A estimativa entra na [Seleção de Runner](#selecao-de-runner), na [Oferta](#oferta) e na admissão do [Run](overview.md#run). O consumo real também alimenta o [Orçamento](cost-and-metrics.md#orcamento) e o [Custo por Entrega aceita](cost-and-metrics.md#custo-por-entrega-aceita) em outra dimensão: dinheiro, não capacidade.
