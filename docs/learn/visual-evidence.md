# Evidências visuais, referências e revisão visual

Uma entrega de interface só está certa se a tela estiver certa. Verificações de código não olham a tela. Esta página ensina como a IntraCode guarda capturas, compara com uma referência e decide o aceite.

## <a id="evidencia-visual"></a>Evidência visual

Uma captura descrita em texto pelo agente não prova nada. A imagem pode estar reduzida, editada ou pertencer a outro commit.

Uma **Evidência visual** é a captura original de uma tela, registrada sob o **Contrato de evidência visual**. O registro liga os bytes a um Run, a uma base e a um commit. Ele guarda cenário, passos, resultado esperado, resultado observado e dispositivo. O Orchestrator lê os bytes para obter formato e dimensões. Ele não confia na declaração do Harness.

```ts
import {
  createVisualEvidenceMetadata,
  validateVisualEvidence,
} from "@software-factory/core";

declare const png: Uint8Array;

const metadata = createVisualEvidenceMetadata({
  bytes: png,
  runId: "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  baseRef: "refs/remotes/origin/dev",
  baseCommit: "b".repeat(40),
  evaluatedCommit: "c".repeat(40),
  scenario: "login-erro",
  steps: ["abrir login", "enviar senha inválida"],
  expectedResult: "mensagem de erro visível",
  observedResult: "mensagem de erro visível",
  device: { name: "desktop", viewportWidth: 1280, viewportHeight: 720 },
});

const result = validateVisualEvidence({ metadata, bytes: png });
console.log(result.ok ? result.summary.checksum : result.reasons);
```

O exemplo usa [`createVisualEvidenceMetadata`](../reference/core/visual-evidence.md#createVisualEvidenceMetadata) e [`validateVisualEvidence`](../reference/core/visual-evidence.md#validateVisualEvidence). A imagem precisa ser PNG ou JPEG, ter pelo menos 320×240 e no máximo 10 MiB.

<details>
<summary>Detalhe: persistência e recuperação do original</summary>

O Runner envia a captura com o [Fencing token](capacity.md#fencing-token) do Run. O Orchestrator grava metadados e bytes em tabelas separadas, fora da worktree. O original continua disponível sem o Runner que o produziu. Uma recusa devolve apenas motivos, sem ecoar o conteúdo. Os eventos `visual-evidence.recorded`, `visual-evidence.validated` e `visual-evidence.rejected` não carregam bytes nem segredos.

</details>

A Evidência visual é a base do [Contrato de captura](#contrato-de-captura) e da [Revisão visual](#revisao-visual).

## <a id="miniatura-derivada"></a>Miniatura derivada

Listar telas exige imagens pequenas. Uma imagem reduzida perde definição e não serve como prova.

Uma **Miniatura derivada** é um artefato de navegação gerado a partir de uma [Evidência visual](#evidencia-visual). Ela declara papel `derived` e o checksum do original em `derivedFrom`. Ela nunca é aceita como captura original.

```ts
import { createVisualEvidenceThumbnailMetadata } from "@software-factory/core";

declare const smallPng: Uint8Array;

const thumbnail = createVisualEvidenceThumbnailMetadata({
  bytes: smallPng,
  originalChecksum: "d".repeat(64),
});
console.log(thumbnail.role, thumbnail.original, thumbnail.derivedFrom);
```

O exemplo usa [`createVisualEvidenceThumbnailMetadata`](../reference/core/visual-evidence.md#createVisualEvidenceThumbnailMetadata).

<details>
<summary>Detalhe: limites e geração sob demanda</summary>

A miniatura cabe em 280×210 e tem no máximo 2 MiB. O limite fica abaixo do mínimo de um original. O Orchestrator gera a miniatura no primeiro pedido e a guarda separada do original. A validação recusa um derivado apresentado como original com `derivative-not-original`.

</details>

## <a id="referencia-aprovada"></a>Referência aprovada

Sem uma referência versionada, a revisão não sabe contra qual desenho comparar a tela.

Uma **Referência aprovada** é a imagem de um protótipo ou de um design system, por projeto, cenário e dispositivo. Ela guarda origem, formato, dimensões reais, checksum e bytes originais. Cada versão é imutável.

```ts
import {
  createApprovedReferenceMetadata,
  validateApprovedReference,
} from "@software-factory/core";

declare const png: Uint8Array;

const metadata = createApprovedReferenceMetadata({
  bytes: png,
  projectId: "exemplo",
  scenario: "login-erro",
  source: "https://design.exemplo/login",
  sourceKind: "prototype",
  device: { name: "desktop", viewportWidth: 1280, viewportHeight: 720 },
});

const result = validateApprovedReference({ metadata, bytes: png });
console.log(result.ok ? result.metadata.checksum : result.reasons);
```

O exemplo usa [`createApprovedReferenceMetadata`](../reference/core/approved-reference.md#createApprovedReferenceMetadata) e [`validateApprovedReference`](../reference/core/approved-reference.md#validateApprovedReference).

<details>
<summary>Detalhe: versões</summary>

A versão começa em 1 e cresce por projeto, cenário, nome do dispositivo e viewport. Repetir o mesmo registro não cria versão. Mudar metadados ou bytes cria a versão seguinte e preserva as anteriores. O PostgreSQL bloqueia alteração e remoção.

</details>

Para registrar uma referência, siga o [guia de revisão visual](../guides/revisar-evidencias-visuais.md).

## <a id="contrato-de-captura"></a>Contrato de captura

Sem declarar antes o que capturar, o Harness escolhe os cenários. A entrega chega com telas faltando.

Um **Contrato de captura** é a lista de cenários obrigatórios de um Run de interface. Cada cenário tem dispositivo, passos e resultado esperado. O Orchestrator recusa o sucesso do Run sem cobertura completa.

```ts
import { createVisualCaptureContract } from "@software-factory/core";

const contract = createVisualCaptureContract({
  version: 1,
  kind: "visual-capture-contract",
  scenarios: [
    {
      scenario: "login-erro",
      device: { name: "desktop", viewportWidth: 1280, viewportHeight: 720 },
      steps: ["abrir login", "enviar senha inválida"],
      expectedResult: "mensagem de erro visível",
    },
  ],
});
console.log(contract.scenarios.length);
```

O exemplo usa [`createVisualCaptureContract`](../reference/core/visual-capture.md#createVisualCaptureContract). O corpo de `POST /api/runs` recebe o contrato em `captureContract`.

<details>
<summary>Detalhe: coleta no Runner e entrega atômica</summary>

O Runner grava o contrato fora da worktree e entrega ao Harness os caminhos em [`FACTORY_VISUAL_CAPTURE_CONTRACT`](../reference/environment.md#FACTORY_VISUAL_CAPTURE_CONTRACT) e [`FACTORY_VISUAL_EVIDENCE_DIR`](../reference/environment.md#FACTORY_VISUAL_EVIDENCE_DIR). O Harness grava as imagens e um manifesto. O Runner entrega o lote inteiro de uma vez. Uma captura recusada impede a gravação de todas. O Orchestrator exige correspondência exata com o cenário contratado.

</details>

## <a id="navegador-do-run"></a>Navegador do Run

Nenhum agente da IntraCode tem shell. Sem um navegador, ele não abre a tela que acabou de mudar.

O **Navegador do Run** é um Chromium que o projeto libera em `policy.browse`. Ele sobe a aplicação da worktree e só alcança as origens declaradas. O agente abre páginas, age em elementos, confirma resultados, grava as capturas do [Contrato de captura](#contrato-de-captura) e salva o que confirmou como teste Playwright.

```ts
import { parseBrowsePolicy } from "@software-factory/core";

const result = parseBrowsePolicy({
  browse: {
    serve: { command: "bun run dev", url: "http://localhost:{port}" },
    testDir: "e2e",
  },
});
console.log(result.ok ? result.browse?.testDir : result.errors);
```

O exemplo usa [`parseBrowsePolicy`](../reference/core/visual-capture.md#parseBrowsePolicy). O texto das páginas chega ao agente marcado como dado não confiável. Cookies e senhas digitadas nunca aparecem. A decisão está no [ADR 0089](../adr/0089-navegador-com-escopo.md).

## <a id="revisao-visual"></a>Revisão visual

A sessão que produziu a tela tende a aprová-la. Ela também pode julgar uma descrição em vez da imagem.

Uma **Revisão visual** é a [Revisão automatizada](delivery.md#revisao-automatizada) de interface. Ela roda em Run novo, somente leitura, com revisor independente. Ela lê as capturas originais e a versão mais recente de cada [Referência aprovada](#referencia-aprovada). Ela emite um veredito e achados estruturados.

```ts
import { validateVisualReviewDecision } from "@software-factory/core";

const decision = validateVisualReviewDecision({
  verdict: "findings",
  findings: [
    {
      severity: "high",
      referenceId: "ref-login-erro",
      referenceVersion: 1,
      device: { name: "desktop", viewportWidth: 1280, viewportHeight: 720 },
      scenario: "login-erro",
      deviation: "mensagem de erro deslocada 24px",
      evidence: "captura original 1280×720",
    },
  ],
});
console.log(decision.ok);
```

O exemplo usa [`validateVisualReviewDecision`](../reference/core/visual-review.md#validateVisualReviewDecision). Aprovar com achado `critical` ou `high` é recusado.

<details>
<summary>Detalhe: verificações, recusas e persistência</summary>

Cada captura passa por quatro verificações determinísticas: `format`, `dimensions`, `checksum` e `binding`. A revisão exige cobertura de todos os cenários do contrato. Autoaprovação é recusada. Uma revisão inválida nunca vira aprovação: o Run de revisão termina `failed` com motivo `review-invalid`. O registro e os achados redigidos aparecem na API, na CLI e no painel.

</details>

## <a id="obsolescencia-da-revisao-visual"></a>Obsolescência da revisão visual

Uma revisão aprovada sobre um commit antigo não diz nada sobre a tela atual.

A revisão fica `stale` quando a base avança, a ref da base muda, o commit avaliado muda ou a referência ganha versão nova. Veredito, achados e capturas continuam guardados. A revisão `stale` não autoriza o aceite.

```ts
import { evaluateVisualReviewValidity } from "@software-factory/core";

const validity = evaluateVisualReviewValidity({
  visualReview: {
    baseRef: "refs/remotes/origin/dev",
    baseCommit: "b".repeat(40),
    evaluatedCommit: "c".repeat(40),
  },
  currentBase: { ref: "refs/remotes/origin/dev", commit: "d".repeat(40) },
});
console.log(validity.validity, validity.reasons); // stale [ "base-advanced" ]
```

O exemplo usa [`evaluateVisualReviewValidity`](../reference/core/visual-review.md#evaluateVisualReviewValidity).

## <a id="gate-de-aceite-visual"></a>Gate de aceite visual

Provas de entrega, verificação e revisão de código não bastam para uma entrega de interface.

O **Gate de aceite visual** vale para Runs com [Contrato de captura](#contrato-de-captura). Ele exige uma Revisão visual atual e aprovada, com todos os cenários cobertos, capturas íntegras e referências vigentes. Runs sem contrato seguem o [Modelo de aceite](delivery.md#modelo-de-aceite) sem mudança.

```ts
import {
  createVisualCaptureContract,
  evaluateVisualReviewAcceptance,
} from "@software-factory/core";

const gate = evaluateVisualReviewAcceptance({
  captureContract: createVisualCaptureContract({
    version: 1,
    kind: "visual-capture-contract",
    scenarios: [
      {
        scenario: "login-erro",
        device: { name: "desktop", viewportWidth: 1280, viewportHeight: 720 },
        steps: ["abrir login"],
        expectedResult: "mensagem de erro visível",
      },
    ],
  }),
  sourceRunId: "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
  visualReview: null,
  currentBase: null,
});
console.log(gate.allowed, gate.reasons, gate.requiredAction);
// false [ "missing-visual-review" ] "new-execution"
```

O exemplo usa [`evaluateVisualReviewAcceptance`](../reference/core/review-acceptance.md#evaluateVisualReviewAcceptance).

<details>
<summary>Detalhe: recusa do aceite</summary>

A ação exigida é `rework` para revisão obsoleta ou com achados, e `new-execution` para revisão ausente ou inválida. Na recusa, o estado continua `delivery-persisted`. `POST /api/runs/:id/acceptance` responde `409` e emite `acceptance.refused`.

</details>

## <a id="rework-visual"></a>Rework visual

Um achado que fica no relatório não corrige a tela.

No **Rework visual**, o [Rework](delivery.md#rework) herda o Contrato de captura do Run revisado. Os achados visuais entram como achados do Rework. O novo commit exige capturas novas e uma Revisão visual nova.

```ts
import { visualFindingsToReviewFindings } from "@software-factory/core";

const findings = visualFindingsToReviewFindings([
  {
    severity: "high",
    referenceId: "ref-login-erro",
    referenceVersion: 1,
    device: { name: "desktop", viewportWidth: 1280, viewportHeight: 720 },
    scenario: "login-erro",
    deviation: "mensagem de erro deslocada 24px",
    evidence: "captura original 1280×720",
  },
]);
console.log(findings[0]?.file); // visual:login-erro
```

O exemplo usa [`visualFindingsToReviewFindings`](../reference/core/visual-review.md#visualFindingsToReviewFindings).

<details>
<summary>Detalhe: linhagem e limite</summary>

Um achado visual força o veredito `findings`, mesmo com a revisão de código aprovada. Quando o Rework termina, as revisões visuais anteriores ficam `stale` com `evaluated-commit-mismatch`. A linhagem mostra achado, Rework, captura nova e revisão nova. O [Limite de tentativas de Rework](delivery.md#limite-de-tentativas-de-rework) continua valendo.

</details>
