# Autonomia, entrega e revisão

## <a id="autonomia"></a>Autonomia

Um agente não pode ganhar autoridade só porque um modelo recomendou ou porque a tarefa parece simples. A **Autonomia** é o teto de autoridade de nível 0 a 4 configurado por projeto, branch e natureza da alteração.

As naturezas são `read`, `write`, `integration`, `publication` e `control`. O nível base do projeto é o teto. Overrides de branch e de natureza apenas restringem esse teto; nunca o ampliam. Recomendações de modelo nunca ampliam a autoridade. O teto vale tanto para Tasks quanto para operações estruturadas. A API pública expõe [`resolveAutonomyLevel`](../reference/core/policy-delivery.md#resolveAutonomyLevel).

```ts
import { resolveAutonomyLevel } from "@software-factory/core";

const resolution = resolveAutonomyLevel(
  {
    autonomy: 2,
    autonomyByBranch: { main: 0 },
    autonomyByChangeNature: { publication: 1 },
  },
  { branch: "dev", changeNature: "integration" },
);
console.log(resolution.level, resolution.reasons);
```

<details>
<summary>Detalhe: níveis de autonomia</summary>

| Nível | Autoridade |
|---|---|
| 0 | Explorar, decompor e recomendar; operações de leitura |
| 1 | Implementar e abrir PR em rascunho |
| 2 | Revisar, corrigir e preparar integração; pausar e retomar; decidir propostas Retro |
| 3 | Integrar em branch autorizada (`dev`) |
| 4 | Publicar em ambiente autorizado |

O mínimo por Task é separado: `explore`, `decompose` e `retro` exigem 0; `implement` e `ratchet` exigem 1; `automated-review`, `rework` e `integration-validation` exigem 2. A autorização de escrita também verifica branch `dev`, natureza da alteração, prova de restauração de código e reservas de recurso compartilhado. Integração exige nível 3 ou superior. Publicação exige nível 4. A promoção de `dev` para `main` é sempre recusada pela IntraCode.

</details>

A Autonomia alimenta a [Decisão de política](#decisao-de-politica) e a [Operação estruturada](#operacao-estruturada). Para configurar o projeto, veja o [guia do projeto consumidor](../guides/configurar-projeto-consumidor.md).

## <a id="decisao-de-politica"></a>Decisão de política

Sem uma decisão explícita e separada, uma recomendação pode parecer autorização e ninguém sabe por que uma operação parou. A **Decisão de política** é o resultado determinístico da avaliação de uma operação ou Task: `accepted`, `blocked` ou `requires-confirmation`.

A decisão vem com checks e motivos separados. Ela é distinta da [Recomendação](decisions.md#recomendacao) e da escolha efetiva. `accepted` permite o efeito. `blocked` recusa com motivo. `requires-confirmation` registra que a política permite, mas a operação irreversível ou sensível ainda precisa de confirmação humana estruturada. A decisão não executa efeito por si só.

```json
{
  "decision": "requires-confirmation",
  "policies": [
    { "name": "autonomy", "ok": true, "reason": null },
    { "name": "confirmation", "ok": false, "reason": "confirmation required" }
  ],
  "effectiveChoice": "pause-implementations"
}
```

A Decisão de política sustenta a [Operação estruturada](#operacao-estruturada) e aparece na [Central de decisões](#central-de-decisoes).

## <a id="operacao-estruturada"></a>Operação estruturada

Se cada superfície inventa seu próprio comando, a política diverge entre API, CLI, MCP e web e o efeito não fica auditável. Uma **Operação estruturada** é o contrato único de comando humano com ator, entrada, políticas aplicáveis, efeito pretendido, alternativas, recomendação quando houver, escolha efetiva, resultado e limpeza.

A operação é validada pela política e auditada sem segredos nem raciocínio privado. API, CLI, MCP e web usam o mesmo catálogo. O catálogo cobre criar Trigger, responder a bloqueio, aprovar ou rejeitar decisão, repetir Run bloqueado, cancelar operação, pausar ou retomar implementações, autorizar integração, autorizar publicação, promover `dev` para `main` e decidir proposta Retro. A [Recomendação](decisions.md#recomendacao) de um modelo, quando existe, fica separada da escolha efetiva e nunca autoriza efeito. A promoção de `dev` para `main` é sempre bloqueada. A API pública expõe [`OPERATION_CATALOG`](../reference/core/operations.md#OPERATION_CATALOG).

```json
{
  "kind": "pause-implementations",
  "actor": { "id": "operador", "surface": "cli" },
  "decision": "accepted",
  "effectiveChoice": "pause-implementations",
  "result": { "status": "paused", "projectId": "exemplo" },
  "cleanup": { "required": false, "status": "not-required", "actions": [] }
}
```

<details>
<summary>Detalhe: confirmação e autonomia por operação</summary>

Operações irreversíveis ou que alteram controle, integração ou publicação exigem confirmação humana estruturada (`confirmation: { confirmed: true, by }`). Sem confirmação, a decisão é `requires-confirmation` e o pedido fica pendente auditado, sem efeito. Integração exige autonomia nível 3 na natureza `integration`; publicação exige nível 4 na natureza `publication`; pausa, retomada e decisão de proposta Retro exigem nível 2 na natureza `control`. Toda tentativa com projeto conhecido gera auditoria em `operations` e evento `operation.recorded`.

</details>

A Operação estruturada é a base do [Comando em linguagem natural](#comando-em-linguagem-natural), da [Central de decisões](#central-de-decisoes) e da [Superfície MCP](#superficie-mcp). A auditoria aparece em `GET /api/operations` e em `operations`. Para operar a central, veja o [guia da central de decisões](../guides/operar-central-de-decisoes.md).

## <a id="controle-de-run"></a>Controle de Run

Uma pessoa pode intervir em um Run sem tocar no Runner nem no banco:

- **Cancelar** encerra um Run que ainda não terminou e exige confirmação. O Runner para o Harness e preserva para recuperação o que não foi entregue.
- **Redirecionar** muda o **Direcionamento** de um Run na fila: o Runner ou o modelo que uma pessoa fixou. Ele restringe a política do projeto e nunca a amplia.
- **Pedir correção** transforma feedback sobre uma entrega revisada em um [Rework](#rework), na mesma branch e no mesmo PR. Ele conta no [limite de tentativas](#limite-de-tentativas-de-rework) e passa por nova revisão.

As três são [Operações estruturadas](#operacao-estruturada). Na CLI, use `run cancel`, `run redirect` e `run request-rework`.

## <a id="spec"></a>Spec

Um pedido como "mostre o frete no pedido" deixa decisões em aberto. A **Spec** registra o que foi combinado: objetivo, decisões, critérios testáveis, itens fora do escopo e perguntas abertas.

1. Você envia uma mensagem. Um [Run](./overview.md#run) somente leitura do arquiteto lê o projeto e devolve uma versão da Spec com os Recortes.
2. Você responde às perguntas ou pede mudanças. Cada resposta válida é uma nova versão.
3. Você aprova uma versão pelo número. Uma pergunta aberta impede a aprovação.
4. **Publicar** cria uma Issue com uma sub-Issue por Recorte. **Despachar** cria um Run Implement por Recorte, e as dependências definem a ordem.

Use a página Planejar do painel ou `spec discuss`, `spec publish` e `spec dispatch` na CLI.

## <a id="comando-em-linguagem-natural"></a>Comando em linguagem natural

Um operador escreve "pausar implementações porque a fila de revisão está cheia". Executar esse texto direto daria ao interpretador uma autoridade que ele não tem. O **Comando em linguagem natural** é a entrada textual de operador interpretada deterministicamente como uma Operação estruturada proposta.

O interpretador extrai campos estruturados e não executa efeitos diretamente. A proposta passa pela política e pela Autonomia antes de qualquer efeito. Operações irreversíveis ou de controle, integração e publicação exigem confirmação humana estruturada. A auditoria é sanitizada e separa recomendação de escolha efetiva. A API, a CLI e a [Central de decisões](#central-de-decisoes) compartilham o mesmo contrato. A API pública expõe [`interpretNaturalLanguageCommand`](../reference/core/operations.md#interpretNaturalLanguageCommand).

```ts
import { interpretNaturalLanguageCommand } from "@software-factory/core";

const proposal = interpretNaturalLanguageCommand(
  "Pausar implementações porque a fila de revisão está cheia",
);
console.log(proposal.recognized, proposal.kind, proposal.input);
```

<details>
<summary>Detalhe: interpretação sem efeito</summary>

O interpretador é puro e determinístico: não consulta rede nem modelo generativo. Ele reconhece comandos em português e inglês para todo o catálogo, extrai motivo, `runId`, `decisionId`, `operationId`, ambiente, branch, Task, ticket e JSON estruturado. Trechos JSON passam por sanitização e perdem chaves de raciocínio privado. Comando fora do catálogo retorna `recognized: false` com motivo, sem operação proposta. O texto original é sanitizado com os segredos conhecidos.

</details>

O Comando em linguagem natural alimenta a [Central de decisões](#central-de-decisoes) e a [Superfície MCP](#superficie-mcp). Ele não substitui a política.

## <a id="central-de-decisoes"></a>Central de decisões

Quando um Run bloqueia ou uma operação pede confirmação, o operador precisa procurar em API, logs e conversa. O contexto se perde. A **Central de decisões** é a leitura operacional persistida pelo Orchestrator que reúne Runs bloqueados, decisões pendentes, aprovações, revisões, filas e o estado de aceite de cada Run.

A central mostra Runs bloqueados com motivo, [Contexto do Run](context-and-recovery.md#contexto-por-run) verificado, artefatos e evidências. Mostra decisões pendentes e aprovações derivadas das Operações estruturadas, [Contrato de revisão](#contrato-de-revisao), [Regime de fila](queues-and-maintenance.md#regime-de-fila) por tipo e estado e os cinco estados do [Modelo de aceite](#modelo-de-aceite). É uma leitura determinística, sem nova autoridade, sem nova tabela e sem conversa do Harness. A resposta é sanitizada contra segredos e raciocínio privado.

```text
Central de decisões
  blockedRuns       → motivo + contexto verificado + artefatos + provas
  pendingDecisions  → operações que aguardam confirmação
  approvals         → decisões humanas com escolha efetiva
  reviews           → vínculo, veredito e achados
  queues + regime   → filas por tipo/estado e pausa
  acceptance.states → cinco estados de aceite
```

A central é a mesma em `GET /api/decisions-center`, `GET /api/decisions`, CLI `decisions` e painel. Executar as ações continua na camada de Operações estruturadas. Para operar a central, veja o [guia da central de decisões](../guides/operar-central-de-decisoes.md).

## <a id="superficie-mcp"></a>Superfície MCP

Clientes MCP precisam operar a IntraCode sem ganhar um caminho privilegiado nem duplicar regras. A **Superfície MCP** é o adaptador stdio JSON-RPC 2.0 local que expõe o mesmo catálogo de Operações estruturadas, comandos em linguagem natural e leituras da central do Orchestrator sem regra ou efeito próprios.

A superfície força `actor.surface = "mcp"` e usa as mesmas rotas do Orchestrator: `POST /api/operations` para operações, `POST /api/commands` para comandos em linguagem natural, `GET /api/decisions-center` para a central e `GET /api/operations` e `GET /api/operations/:id` para a trilha de operações. Não valida política por conta própria, não injeta confirmação e não altera o `kind` da ferramenta. Fora do loopback, o cliente precisa de um token ([expor na Tailnet](../guides/expor-na-tailnet.md)). A API pública expõe [`OPERATION_CATALOG`](../reference/core/operations.md#OPERATION_CATALOG) como fonte das ferramentas.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "get_decisions_center",
    "arguments": { "projectId": "exemplo" }
  }
}
```

A Superfície MCP oferece uma ferramenta por operação, mais `natural_language_command`, `get_decisions_center`, `list_operations` e `get_operation`. O transporte é stdio com mensagens JSON-RPC por linha. Erros HTTP do Orchestrator retornam `isError: true` com o conteúdo sanitizado. Para conectar um cliente, veja o [guia MCP](../guides/conectar-cliente-mcp.md).

## <a id="contrato-de-entrega-de-codigo"></a>Contrato de entrega de código

Um relatório de testes escrito pelo agente não prova que o commit foi verificado nem que o diferencial é o mesmo. O **Contrato de entrega de código** é o registro versionado que vincula commit SHA, base SHA, diferencial sanitizado, verificações determinísticas executadas pelo Runner e evidências com checksums SHA-256 à versão exata.

O contrato é fechado por um checksum de vínculo canônico. Declarações textuais do Harness não comprovam verificação. As verificações vêm da política (`policy.verificationCommands`); sem configuração explícita, `git diff --check` é obrigatório. Evidências e verificações sem checksum, vínculo divergente ou verificação reprovada invalidam a entrega. O evento e o artefato `code-delivery` guardam checksums, não segredos. A API pública expõe [`validateCodeDelivery`](../reference/core/policy-delivery.md#validateCodeDelivery).

```text
code-delivery (version 1)
  runId + task
  baseSha + commitSha
  diff (sanitizado) + diffChecksum (SHA-256)
  checks[]: name, command, source "runner", status, exitCode, outputChecksum
  evidence[]: kind, checksum, bytes
  bindingChecksum (SHA-256 canônico)
```

O contrato nasce no Runner depois do commit das alterações aprovadas na worktree. Ele alimenta a [Publicação de código](#publicacao-de-codigo), a [Revisão automatizada](#revisao-automatizada) e as [Provas](context-and-recovery.md#prova). Para revisar e integrar, veja o [guia de revisão e integração](../guides/revisar-e-integrar-entrega.md).

## <a id="publicacao-de-codigo"></a>Publicação de código

Publicar direto na branch base ou reenviar push após uma queda duplica branches, PRs ou sobrescreve histórico. A **Publicação de código** é o vínculo persistido de um Run com branch próprio, commit verificado no remoto e PR em rascunho vinculados ao commit exato.

O publicador isolado atua somente na worktree do Run. Ele persiste o vínculo antes do push e envia `factory/run/<runId>`, nunca a branch base nem `main`. Depois verifica o commit remoto contra o commit persistido e abre ou atualiza um PR em rascunho com resumo, diferencial, verificações e link de evidências. Retry, queda ou perda de resposta reconciliam de forma idempotente pelo branch estável e pelo PR existente. Force push só ocorre no branch próprio quando `policy.allowForcePush` permite. `dev` nunca é promovida para `main`. A API pública expõe [`evaluatePublicationPolicy`](../reference/core/policy-delivery.md#evaluatePublicationPolicy).

```ts
import { evaluatePublicationPolicy, runPublicationBranch } from "@software-factory/core";

const runId = "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f";
const decision = evaluatePublicationPolicy({
  runId,
  baseBranch: "dev",
  baseSha: "a".repeat(40),
  commitSha: "b".repeat(40),
});
console.log(runPublicationBranch(runId), decision.allowed, decision.reasons);
```

<details>
<summary>Detalhe: estados da publicação</summary>

A publicação passa por `prepared`, `pushed`, `published` ou `failed`, com transições controladas. Eventos `publish.push_verified`, `publish.pr_created` e `publish.failed` são sanitizados e não guardam credenciais. Commit local ainda não publicado continua bloqueando a limpeza e preservando a worktree. Commit local publicado e verificado libera a limpeza da worktree limpa. O [Rework](#rework) atualiza o mesmo branch e o mesmo PR em rascunho da linhagem.

</details>

A Publicação de código entrega o candidato para a [Revisão automatizada](#revisao-automatizada). Ela não integra nem publica em ambiente.

## <a id="revisao-independente"></a>Revisão independente

Quem produziu a mudança não pode ser quem a aprova. A **Revisão independente** é a avaliação de uma versão por um responsável que não participou da produção nem da correção dessa versão.

Na IntraCode, a revisão acontece em Run novo com identidade própria. A aprovação é rejeitada quando o revisor coincide com qualquer identidade que produziu ou corrigiu o commit avaliado. Revisão e correção têm papéis distintos, registrados na [Identidade de revisão](#identidade-de-revisao). A aprovação humana de [Automanutenção](#automanutencao) não substitui a Revisão independente.

```text
produtor  → commit A
corretor  → commit B
revisor   → Run novo, identidade diferente de produtor e corretor
```

A Revisão independente é executada como [Revisão automatizada](#revisao-automatizada). Ela é pré-requisito da [Entrega aceita](#entrega-aceita).

## <a id="revisao-automatizada"></a>Revisão automatizada

Revisar na mesma sessão de produção contamina o contexto e permite escrita sobre o código revisado. A **Revisão automatizada** é a Task executada em Run novo com contexto novo derivado do pacote de contexto e das evidências persistidas. Ela não reutiliza sessão do Harness nem tem permissão de escrita sobre o código revisado.

O Run de revisão recebe um contexto derivado do [Contexto do Run](context-and-recovery.md#contexto-por-run) e do contrato de entrega do Run de origem. Ele materializa uma worktree descartável no commit avaliado e roda com permissões de leitura. O resultado é uma aprovação ou achados estruturados vinculados ao commit, base, diferencial, verificações determinísticas e evidências. [Falha de ambiente](decisions.md#falha-de-ambiente) no Run de revisão é reportada como ambiente, nunca como achado funcional. A revisão só começa depois de um Run de escrita terminar `succeeded` com `code-delivery` válido e contexto disponível. A API pública expõe [`createReviewArtifact`](../reference/core/review-acceptance.md#createReviewArtifact) no contrato de revisão.

```text
Run implement succeeded com code-delivery válido
  → Run automated-review novo (somente leitura)
  → veredito approved ou findings vinculado ao commit avaliado
```

A Revisão automatizada produz o [Contrato de revisão](#contrato-de-revisao). Achados disparam [Rework](#rework).

## <a id="identidade-de-revisao"></a>Identidade de revisão

Sem registrar quem é o revisor, não há como provar que ele não é o mesmo agente ou o mesmo Run do produtor. A **Identidade de revisão** é o conjunto de Run de origem, Runner, papel e identidade do agente e do Harness.

Os papéis são `producer`, `corrector` e `reviewer`. A aprovação é rejeitada quando o revisor coincide com qualquer identidade que produziu ou corrigiu o commit avaliado, seja pelo mesmo Run de origem, seja pela combinação Runner, Harness e agente. O Orchestrator reavalia a independência no momento de aceitar a revisão. A API pública expõe [`ReviewIdentity`](../reference/core/review-acceptance.md#ReviewIdentity).

```json
{
  "runId": "6c2a9f10-2a6b-4c7d-8e1f-3f1d2c9a7b4e",
  "runnerId": "runner-local",
  "role": "reviewer",
  "harness": "opencode",
  "agent": "opencode-go/deepseek-v4.1-flash#low"
}
```

A Identidade de revisão integra o [Contrato de revisão](#contrato-de-revisao) e protege a [Revisão independente](#revisao-independente).

## <a id="contrato-de-revisao"></a>Contrato de revisão

Uma aprovação textual sem vínculo de commit, verificações e evidências não permite auditar nem invalidar a revisão. O **Contrato de revisão** é o artefato estruturado `review` com vínculo ao Run de origem, à base, ao commit avaliado, ao diferencial e às evidências.

O contrato contém `sourceRunId`, `baseRef`, `baseCommit`, `evaluatedCommit`, diferencial e `diffChecksum`, verificações determinísticas do Runner com resultado e checksum, evidências obrigatórias checksumadas, identidade do revisor, veredito e achados com severidade, arquivo, localização, descrição e evidência. Aprovação exige achados vazios e todas as verificações obrigatórias aprovadas. Vínculo ausente, commit divergente, verificação ausente ou reprovada ou evidência faltante invalidam a revisão. A API pública expõe [`parseReviewArtifact`](../reference/core/review-acceptance.md#parseReviewArtifact) e [`validateReviewArtifact`](../reference/core/review-acceptance.md#validateReviewArtifact).

```text
review (version 1)
  sourceRunId + baseRef + baseCommit + evaluatedCommit
  diff + diffChecksum
  checks[]: verificações determinísticas do Runner com checksum
  evidence[]: diff, report, run-summary, source-context, source-delivery
  reviewer: identidade de revisão (papel reviewer)
  verdict: approved | findings
  findings[]: severity, file, line, description, evidence
  bindingChecksum
```

O Contrato de revisão alimenta a [Linhagem de Rework](#linhagem-de-rework) e as [Provas](context-and-recovery.md#prova). Ele também permite publicar o veredito no PR ou Issue vinculado ao commit exato.

## <a id="rework"></a>Rework

Quando a revisão encontra achados, corrigir na sessão de revisão mistura papéis e perde o vínculo com o commit revisado. O **Rework** é a Task de escrita executada em Run novo com os achados delimitados e o commit e a base exatos de uma Revisão automatizada que produziu `findings`.

O Rework roda em worktree isolada. Produz novo commit e evidências, dispara nova Revisão automatizada em Run novo com identidade de revisor independente e atualiza o mesmo PR em rascunho da linhagem. O contrato `code-delivery` mantém a base da revisão e exige alteração real além do commit revisado. A API pública expõe [`buildReworkRequest`](../reference/core/review-acceptance.md#buildReworkRequest) e [`validateReworkRequest`](../reference/core/review-acceptance.md#validateReworkRequest).

```json
{
  "version": 1,
  "reviewRunId": "6c2a9f10-2a6b-4c7d-8e1f-3f1d2c9a7b4e",
  "sourceRunId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  "baseRef": "refs/remotes/origin/dev",
  "baseCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "evaluatedCommit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "attempt": 1,
  "maxAttempts": 2,
  "branchOwnerRunId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  "findings": [
    {
      "severity": "high",
      "file": "src/regra.ts",
      "line": 42,
      "description": "Caso de borda sem teste.",
      "evidence": "linha 42 do diferencial"
    }
  ]
}
```

O Rework é limitado pelo [Limite de tentativas de Rework](#limite-de-tentativas-de-rework) e registrado na [Linhagem de Rework](#linhagem-de-rework). Quando o Run revisado tem Contrato de captura de interface, o Rework também herda o contrato, produz novas capturas originais vinculadas ao novo commit e dispara nova Revisão visual independente; veja [Rework visual](visual-evidence.md#rework-visual). Para revisar e integrar, veja o [guia de revisão e integração](../guides/revisar-e-integrar-entrega.md).

## <a id="limite-de-tentativas-de-rework"></a>Limite de tentativas de Rework

Sem limite, um ciclo revisão, correção e revisão pode girar para sempre e prender trabalho e custo. O **Limite de tentativas de Rework** é a política configurável `maxReworkAttempts`, com padrão 2, que limita quantos Rework podem ser agendados no ciclo.

Enquanto há tentativa disponível, achados agendam um novo Rework. Quando o limite é atingido, o ciclo termina `blocked` para decisão humana sem esperar dentro do Run. O Run de revisão continua válido como `findings` e os eventos `rework.exhausted` registram a parada. A API pública expõe [`decideRework`](../reference/core/review-acceptance.md#decideRework).

```ts
import { decideRework } from "@software-factory/core";

const disposition = decideRework({
  verdict: "findings",
  previousAttempt: 2,
  maxAttempts: 2,
});
console.log(disposition.action, disposition.maxAttempts);
```

O limite protege o ciclo de [Rework](#rework). A [Linhagem de Rework](#linhagem-de-rework) mostra o uso do limite em `used`, `max` e `exhausted`.

## <a id="linhagem-de-rework"></a>Linhagem de Rework

Achado, correção, novo commit e nova revisão precisam ser rastreáveis para provar independência e continuidade. A **Linhagem de Rework** é a relação auditável achado → Rework → novo commit → nova Revisão.

A relação é vinculada por `run_reworks`, revisões e publicação no branch e no PR da linhagem. Só um Run `rework` vinculado em `run_reworks` pode publicar no branch do seu Run raiz. A API expõe a linhagem em `GET /api/runs/:id/rework`, `GET /api/runs/:id/lineage`, `run rework` e `run lineage`.

```text
review-1 (findings)
  → rework-1 (commit C)
  → review-2 (revisor independente)
  → commit C publicado no branch/PR do Run raiz
```

A Linhagem de Rework reutiliza a [Linhagem](context-and-recovery.md#linhagem) e o [Contrato de revisão](#contrato-de-revisao). Ela prepara a leitura de aceite das entregas.

## <a id="entrega-incompleta"></a>Entrega incompleta

Um trabalho preservado pela metade não pode ser confundido com entrega recuperável. Uma **Entrega incompleta** é o trabalho preservado que ainda não reúne todos os artefatos exigidos para uma [Entrega persistida](#entrega-persistida).

Os artefatos obrigatórios são `report` e `run-summary`. Um deles ausente, ilegível ou com checksum inválido mantém o trabalho como Entrega incompleta. O trabalho local preservado na área de recuperação impede a limpeza até existir entrega verificável.

```text
artefato report presente
artefato run-summary ausente ou checksum inválido
→ trabalho preservado, Entrega incompleta, limpeza bloqueada
```

A Entrega incompleta não conta como [Entrega persistida](#entrega-persistida) nem como [Entrega aceita](#entrega-aceita).

## <a id="entrega-persistida"></a>Entrega persistida

Se o resultado só existe na worktree do Runner original, limpar a worktree apaga a entrega. Uma **Entrega persistida** é o resultado cujos artefatos obrigatórios podem ser recuperados sem o Runner original.

Os artefatos verificados ficam no PostgreSQL com checksum SHA-256. A API recupera conteúdo e checksum mesmo depois que o Runner e a worktree desaparecem. A limpeza da worktree só ocorre depois que a entrega está persistida e sem alterações locais não persistidas. O `run-context` auxilia o contexto, mas não substitui `report` e `run-summary`.

```json
{
  "kind": "report",
  "content": "Relatório verificado do Run.",
  "checksum": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

A Entrega persistida é o segundo estado do [Modelo de aceite](#modelo-de-aceite). Ela libera a [Limpeza](context-and-recovery.md#limpeza) dos recursos exclusivos e habilita as próximas validações.

## <a id="entrega-integrada"></a>Entrega integrada

Aprovar uma revisão não garante que o commit compõe com a base atual nem que a integração foi autorizada. Uma **Entrega integrada** é o resultado incorporado à branch de destino `dev` pela operação estruturada *authorize-integration*.

A operação exige autonomia efetiva nível 3 ou superior na natureza `integration` e confirmação humana estruturada. Também exige o Run `succeeded` e Provas atuais `delivery`, `verification` e `validation` — com validação `valid` — para o commit aprovado contra a base observada. Para Runs de escrita (`implement`, `ratchet` e `rework`), exige também prova `review` independente aprovada atual para o mesmo commit e base, conforme a [Revisão independente](#revisao-independente). A execução usa clone temporário fora do checkout principal, confere a base exata, faz merge `--no-ff`, envia a branch ao remoto sem force push, verifica o topo remoto e remove o workspace. A transação grava `run_integrations`, a auditoria sanitizada e os eventos correspondentes. Níveis 0 a 2 preparam a composição e registram o impedimento, sem tocar no remoto.

```text
commit aprovado
  + Task Integration validation atual (valid)
  + Revisão independente aprovada atual
  + autonomia nível 3+ em integration
  + confirmação humana estruturada
→ merge --no-ff em dev em workspace isolado
→ run_integrations gravado, Entrega integrada
```

A Entrega integrada depende da [Task Integration validation](context-and-recovery.md#task-integration-validation) e da [Base do projeto](context-and-recovery.md#base-do-projeto) atual. A promoção de `dev` para `main` acontece fora da IntraCode; a IntraCode recusa a operação.

## <a id="entrega-aceita"></a>Entrega aceita

Um PR aprovado ou uma entrega integrada ainda não é aceite. O aceite exige verificações determinísticas e Revisão independente aprovadas sobre o commit atual. Uma **Entrega aceita** é o resultado que satisfaz os critérios de aceite aplicáveis, com evidências verificadas.

A Entrega aceita exige Provas atuais `delivery`, `verification` e `review` sobre o commit atual, contra a base observada. Revisão com achados, prova obsoleta, commit divergente ou prova ausente bloqueiam. O veredito é publicado no PR ou Issue vinculado ao commit exato. Aceitar não integra nem publica.

```text
delivery + verification + review atuais sobre o commit atual
→ delivery-accepted
```

A Entrega aceita é um dos estados do [Modelo de aceite](#modelo-de-aceite). Ela é pré-requisito da [Entrega publicada](#entrega-publicada).

## <a id="entrega-publicada"></a>Entrega publicada

Aceitar uma entrega não significa disponibilizá-la em um ambiente. Uma **Entrega publicada** é o resultado disponibilizado no ambiente autorizado pela operação estruturada *authorize-publication*, distinta do aceite e da integração.

A operação exige autonomia efetiva nível 4 na natureza `publication` e ambiente permitido por `allowedEnvironments` (padrão `staging`). Também exige confirmação humana estruturada e prova aplicável da entrega aceita, com Provas atuais de entrega, verificação e revisão independente aprovada. A transação grava `run_environment_publications` com o ambiente, o commit avaliado, a operação, o ator e as provas. Repetir a publicação aceita para o mesmo Run e ambiente é idempotente. Níveis inferiores, ambiente não autorizado e prova ausente ou obsoleta são bloqueados e auditados.

```json
{
  "environment": "staging",
  "status": "published",
  "evaluatedCommit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "operationId": "operation:pub-1"
}
```

A Entrega publicada depende da [Entrega aceita](#entrega-aceita) e das [Provas](context-and-recovery.md#prova). Ela é o último estado do [Modelo de aceite](#modelo-de-aceite).

## <a id="modelo-de-aceite"></a>Modelo de aceite

Sem uma classificação distinta, "entregue" pode significar Run encerrado, artefato persistido, integrado, aceito ou publicado. O **Modelo de aceite** é a classificação em cinco estados distintos.

Os estados são Run encerrado, [Entrega persistida](#entrega-persistida), [Entrega integrada](#entrega-integrada), [Entrega aceita](#entrega-aceita) e [Entrega publicada](#entrega-publicada). A [Entrega aceita](#entrega-aceita) exige verificações determinísticas e Revisão independente aprovadas sobre o commit atual. A [Entrega publicada](#entrega-publicada) exige a operação *authorize-publication* autorizada em nível 4 com registro persistido para o commit esperado. Os cinco estados são distintos e não se substituem. A API pública expõe [`evaluateAcceptanceState`](../reference/core/review-acceptance.md#evaluateAcceptanceState).

```text
run-closed          → Run terminal
delivery-persisted  → artefatos verificados recuperáveis sem o Runner original
delivery-integrated → incorporado a dev por authorize-integration nível 3+
delivery-accepted   → verificações + revisão independente atuais
delivery-published  → ambiente autorizado por authorize-publication nível 4
```

O Modelo de aceite é exibido na [Central de decisões](#central-de-decisoes) e alimenta o [Custo por Entrega aceita](cost-and-metrics.md#custo-por-entrega-aceita) e as [Métricas de entrega e confiabilidade](cost-and-metrics.md#metricas-de-entrega-e-reliabilidade). Para Runs de interface com Contrato de captura, a Entrega aceita também exige o [Gate de aceite visual](visual-evidence.md#gate-de-aceite-visual) aprovado. Para conduzir o ciclo, veja o [guia de revisão e integração](../guides/revisar-e-integrar-entrega.md).

## <a id="automanutencao"></a>Automanutenção

Se a IntraCode mudar a si mesma, uma revisão automatizada ou um Trigger derivado pode fechar o ciclo sem humano. A **Automanutenção** é a política do projeto consumidor que identifica mudanças na própria IntraCode independentemente da Task de origem.

A política exige Revisão independente aprovada e aprovação humana explícita vinculada ao Run e ao commit antes de qualquer integração. A aprovação humana não substitui a revisão. A auditoria sanitizada registra origem, decisão humana e resultado. A política proíbe novo Trigger de automanutenção derivado de Run que mudou a própria IntraCode ou de cadeia recursiva, com motivo registrado e sem criar Run nem runtime. Trabalho manual novo na IntraCode continua permitido. <a id="admissao-de-automanutencao"></a>Um Run da IntraCode só começa se o projeto tem Orçamento próprio e se a IntraCode em uso não roda do checkout que ele mudaria ([ADR 0093](../adr/0093-releases-instaladas-e-automanutencao.md)). A API pública expõe [`resolveSelfMaintenancePolicy`](../reference/core/operations.md#resolveSelfMaintenancePolicy).

```text
Run na própria IntraCode
  → Revisão independente aprovada
  → aprovação humana explícita vinculada a self-maintenance:<runId>:<commit>
  → integração autorizada
Trigger derivado de Run de automanutenção → recusado sem Run nem runtime
```

A Automanutenção usa a [Revisão independente](#revisao-independente), a [Operação estruturada](#operacao-estruturada) e a [Origem e linhagem de Trigger/Run](queues-and-maintenance.md#origem-e-linhagem-de-trigger) para recusar cadeias recursivas.
