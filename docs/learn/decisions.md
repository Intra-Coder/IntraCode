# Modelos de decisão e fallback

## <a id="definicao-de-modelo-de-decisao"></a>Definição de Modelo de decisão

Uma pergunta feita a um modelo muda se o texto mudar. Sem versão imutável, a mesma avaliação e a mesma recomendação não são reproduzíveis. Uma **Definição de Modelo de decisão** é uma pergunta fechada com alternativas discretas, limiares, identificador, versão e hash imutáveis após uso.

Qualquer mudança cria nova versão. O conteúdo tem identificador, título, descrição opcional, pergunta, pelo menos duas alternativas com identificador e rótulo únicos e limiares opcionais com métrica, operador e valor. O hash SHA-256 cobre conteúdo e versão. Definições usadas não são editadas. A API pública expõe [`buildDecisionModelDefinition`](../reference/core/decisions.md#buildDecisionModelDefinition) e [`validateDecisionModelDefinition`](../reference/core/decisions.md#validateDecisionModelDefinition).

```ts
import { buildDecisionModelDefinition } from "@software-factory/core";

const definition = buildDecisionModelDefinition(
  {
    id: "effort-choice",
    question: "Qual esforço a Task exige?",
    alternatives: [
      { id: "low", label: "Baixo" },
      { id: "medium", label: "Médio" },
      { id: "high", label: "Alto" },
    ],
    thresholds: [
      { id: "complexity", metric: "complexity", operator: ">=", value: 2 },
    ],
  },
  1,
);
console.log(definition.id, definition.version, definition.hash.length);
```

<details>
<summary>Detalhe: limites e conteúdo proibido da definição</summary>

O identificador aceita letras, números, ponto, hífen e sublinhado. A pergunta tem até 500 caracteres. As alternativas são no mínimo duas e no máximo 32. Os limiares usam os operadores `>=`, `>`, `<=`, `<` ou `==`. Chaves de raciocínio privado, conversa, prompt e segredos são recusadas. Definir a mesma versão com conteúdo diferente é conflito de versão.

</details>

A Definição de Modelo de decisão orienta a [Recomendação](#recomendacao). Ela é avaliada em [Modo de observação](#modo-de-observacao) e em [Avaliação histórica](#avaliacao-historica).

## <a id="recomendacao"></a>Recomendação

Se a saída do modelo fosse tratada como decisão, trocar o modelo mudaria o que o agente pode fazer. A **Recomendação** é a saída estruturada de um Modelo de decisão com alternativa, confiança e justificativa curta.

A Recomendação é sempre advisory e nunca autorizadora de efeito por si só. Ela traz a identidade da definição, versão e hash, o modelo e versão, a alternativa recomendada, o rótulo, a confiança e a justificativa curta. A saída inválida, fora do contrato ou com segredo vira falha explícita. A API pública expõe [`validateDecisionModelOutput`](../reference/core/decisions.md#validateDecisionModelOutput) e [`DecisionModelRecommendation`](../reference/core/decisions.md#DecisionModelRecommendation).

```json
{
  "definitionId": "effort-choice",
  "definitionVersion": 1,
  "definitionHash": "a7d3f0c2e1b4a9d8c7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4",
  "model": { "id": "opencode-go/deepseek-v4.1-flash", "version": "1.0.0" },
  "recommendedAlternative": "medium",
  "alternativeLabel": "Médio",
  "confidence": 0.74,
  "justification": "Complexidade moderada com risco baixo.",
  "advisoryOnly": true,
  "authorizesEffect": false
}
```

A Recomendação não vence a [Decisão de política](delivery.md#decisao-de-politica) nem a [Autonomia](delivery.md#autonomia). Ela entra no histórico de observação e na ativação dentro da política.

## <a id="modo-de-observacao"></a>Modo de observação

Ativar um modelo sem medir suas recomendações contra resultados reais é apostar. O **Modo de observação** é a avaliação de um Modelo de decisão em que recomendações são comparadas com resultados reais sem influenciar o trabalho.

Cada Run do projeto configura uma versão em observação. A avaliação roda em paralelo ao fluxo determinístico. Ela nunca altera seleção, autorização, execução nem limpeza. O registro guarda entrada sanitizada, política, alternativas, recomendação ou degradação, escolha determinística efetiva, resultado real, limpeza, concordância, custo, latência e falha. Falha, timeout, indisponibilidade ou resposta inválida degradam para regras determinísticas com motivo registrado. A API pública expõe [`parseDecisionObservationConfig`](../reference/core/decision-evaluation.md#parseDecisionObservationConfig) e [`evaluateDecisionObservationAgreement`](../reference/core/decision-evaluation.md#evaluateDecisionObservationAgreement).

```json
{
  "policy": {
    "mode": "observation",
    "observationOnly": true,
    "authorizesEffect": false,
    "influencesSelection": false
  },
  "recommendation": { "recommendedAlternative": "medium", "confidence": 0.74 },
  "effectiveChoice": {
    "source": "deterministic",
    "modelTier": "standard",
    "effort": "medium"
  },
  "agreement": {
    "comparable": true,
    "agreed": true,
    "basis": "outcome-status"
  }
}
```

<details>
<summary>Detalhe: concordância e métricas de observação</summary>

A concordância só existe depois do resultado real. O desfecho é mapeado para uma alternativa primeiro pelo status do Run (`succeeded`, `failed`, `blocked`, e assim por diante) e depois pelo tier e esforço efetivos. Sem recomendação válida, o registro marca `no-recommendation`. Sem alternativa correspondente, marca `unmapped` em vez de inventar concordância. A latência é medida ao redor da chamada do adapter. O custo é registrado quando o adapter ou a configuração informa custo por chamada. O resumo agrega recomendações, degradações, falhas por motivo, taxa de concordância, latência e custo por definição e modelo.

</details>

O Modo de observação não influencia a seleção. Para influenciar dentro da política, o modelo passa antes por [Avaliação histórica](#avaliacao-historica) e [Ativação de Modelo de decisão](#ativacao-de-modelo-de-decisao).

## <a id="conjunto-de-casos-historicos"></a>Conjunto de casos históricos

Avaliar em casos escolhidos a dedo ou com prompts completos vaza segredos e não compara modelos de forma justa. Um **Conjunto de casos históricos** é um conjunto versionado e imutável de casos sanitizados extraídos de Runs terminais reais.

Cada caso tem identidade, Run de origem, fatos permitidos de Ticket, Run e projeto, desfecho real e checksum canônico de entrada. Os fatos de projeto vêm do snapshot imutável do Run quando existe. Segredos e padrões sensíveis são redigidos, o prompt completo e a conversa ficam fora e a entrada é revalidada antes de entrar no conjunto. O conjunto tem identificador, título, descrição, casos ordenados por identificador, versão e hash SHA-256. Mudança de conteúdo cria nova versão; conteúdo idêntico é idempotente. A API pública expõe [`buildHistoricalCaseFromRun`](../reference/core/decision-evaluation.md#buildHistoricalCaseFromRun), [`buildHistoricalCaseSet`](../reference/core/decision-evaluation.md#buildHistoricalCaseSet) e [`validateHistoricalCaseSet`](../reference/core/decision-evaluation.md#validateHistoricalCaseSet).

```json
{
  "id": "exemplo-history",
  "title": "Histórico de Implement",
  "version": 1,
  "cases": [
    {
      "caseId": "case-001",
      "runId": "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
      "inputChecksum": "b7c6d5e4f3a2b1c0d9e8f7a6b5c4a3d2e1f0b9a8c7d6e5f4a3b2c1d0e9f8a7b6",
      "outcome": {
        "status": "succeeded",
        "success": true,
        "effectiveModelTier": "standard",
        "task": "implement",
        "failureCategory": null,
        "failureCause": null,
        "functionalRegression": null
      }
    }
  ],
  "hash": "c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4a3d2e1f0b9a8c7d6e5f4a3b2c1"
}
```

<details>
<summary>Detalhe: construção de casos a partir de Runs terminais</summary>

Só Runs terminais (`succeeded`, `failed`, `blocked`, `cancelled` ou `expired`) entram. O título e o corpo do Ticket derivam de um extrato limitado do texto inicial, nunca do prompt completo. O desfecho real usa a classificação determinística de falha quando existe. Runs não terminais, entradas malformadas e duplicatas são recusados. O evento `historical-case-set.recorded` guarda apenas identidade, versão, hash e quantidade de casos.

</details>

O Conjunto de casos históricos é a base da [Avaliação histórica](#avaliacao-historica). Ele permite comparar modelos e versões sobre a mesma amostra.

## <a id="avaliacao-historica"></a>Avaliação histórica

Sem medir uma definição e um modelo sobre um conjunto fixo, não se sabe acerto, custo, latência nem falhas antes de ativar. A **Avaliação histórica** é a execução de uma Definição de Modelo de decisão sobre um Conjunto de casos históricos versionado.

A avaliação persiste de forma imutável a identidade da definição, do conjunto e do modelo. Para cada caso registra a recomendação ou falha, o desfecho real, a concordância, a latência e o custo. O resumo traz totais, falhas por motivo, taxa de concordância, latência e custo. A Avaliação histórica é sempre advisory e não altera Runs, seleção, autorização nem limpeza. A API pública expõe [`evaluateHistoricalCaseSet`](../reference/core/decision-evaluation.md#evaluateHistoricalCaseSet).

```json
{
  "definition": { "id": "effort-choice", "version": 1 },
  "caseSet": { "id": "exemplo-history", "version": 1 },
  "model": { "id": "fixture-decision-model", "version": "1.0.0" },
  "summary": {
    "totalCases": 20,
    "recommendedCases": 19,
    "failedCases": 1,
    "agreement": {
      "comparableCases": 18,
      "agreedCases": 14,
      "agreementRate": 0.7778
    },
    "cost": {
      "currency": "USD",
      "measuredCases": 20,
      "totalUsd": 0.38,
      "averageUsd": 0.019
    }
  },
  "advisoryOnly": true,
  "authorizesEffect": false
}
```

<details>
<summary>Detalhe: comparação de modelos e versões</summary>

A mesma definição pode ser avaliada com modelos diferentes e o mesmo modelo com versões diferentes do conjunto. A comparação lado a lado usa o mesmo conjunto versionado e expõe concordância, custo e latência por modelo. A avaliação marca a definição como usada, mas nunca a ativa. O evento `decision-evaluation.recorded` guarda apenas identidades, resumo e marcadores advisory, sem entrada, justificativa ou segredo.

</details>

A Avaliação histórica persistida vira uma [Avaliação registrada](#avaliacao-registrada). Sem ela, a ativação é recusada.

## <a id="avaliacao-registrada"></a>Avaliação registrada

Uma ativação sem evidência persistida não pode ser auditada nem reproduzida. Uma **Avaliação registrada** é uma Avaliação histórica persistida em `decision_evaluations` à qual uma [Ativação de Modelo de decisão](#ativacao-de-modelo-de-decisao) deve referenciar.

A Avaliação registrada tem definição, versão, hash e modelo coincidentes com a ativação. Sem essa coincidência, a ativação é recusada e auditada. A avaliação é imutável e continua consultável depois de mudanças de configuração do projeto.

```text
decision_evaluations
  evaluationId = "eval-123"
  definition = effort-choice v1 (hash H)
  model = fixture-decision-model 1.0.0
→ a ativação precisa coincidir definição, versão, hash e modelo
```

A Avaliação registrada é o vínculo entre a [Avaliação histórica](#avaliacao-historica) e a [Ativação de Modelo de decisão](#ativacao-de-modelo-de-decisao). Uma ativação sem avaliação registrada é recusada.

## <a id="ativacao-de-modelo-de-decisao"></a>Ativação de Modelo de decisão

Um modelo em observação ou apenas avaliado não deve influenciar seleção até uma decisão humana explícita. A **Ativação de Modelo de decisão** é a decisão humana explícita, auditada e vinculada a uma Avaliação registrada e à versão específica do Modelo de decisão e da Definição de Modelo de decisão.

A ativação permite que a Recomendação influencie a seleção somente dentro da política do projeto. Ela nunca autoriza efeito por si só. A recomendação só altera tier e esforço dentro de `allowedModels`; não pode rebaixar a classificação determinística. Um `modelTier` explícito do operador prevalece. Falha, timeout, indisponibilidade, resposta inválida ou recomendação fora da política degradam para regras determinísticas com motivo registrado, sem interromper o Run. A ativação exige `decidedBy` humano, motivo opcional e registro imutável. A API pública expõe [`evaluateDecisionActivationRequest`](../reference/core/decisions.md#evaluateDecisionActivationRequest) e [`resolveDecisionActivationSelection`](../reference/core/decisions.md#resolveDecisionActivationSelection).

```json
{
  "policy": {
    "mode": "active",
    "influencesSelection": true,
    "authorizesEffect": false,
    "definitionId": "effort-choice",
    "definitionVersion": 1,
    "activation": {
      "evaluationId": "eval-123",
      "decidedBy": "operador",
      "reason": "Melhor concordância na amostra"
    }
  },
  "effectiveChoice": {
    "source": "decision-model",
    "modelTier": "standard",
    "effort": "medium"
  }
}
```

<details>
<summary>Detalhe: recusas e histórico da ativação</summary>

Ativação sem avaliação, com avaliação de outra definição, versão, hash ou modelo, ou com segredo é recusada com motivo e auditada em `decision-activation.refused`. A ativação aceita registra snapshot imutável e emite `decision-activation.activated`. O histórico reutiliza `decision_observations` com `mode: "active"`, `influencesSelection: true` e `authorizesEffect: false`, incluindo política, alternativa, recomendação e escolha efetiva. A desativação emite `decision-activation.disabled` e devolve o projeto ao modo determinístico.

</details>

A Ativação de Modelo de decisão fecha o ciclo da [Definição de Modelo de decisão](#definicao-de-modelo-de-decisao). Para configurar o ciclo, veja o [guia do modelo de decisão](../guides/configurar-modelo-de-decisao.md).

## <a id="fallback"></a>Fallback

Quando o modelo preferido falha, esgota o limite do provedor ou fica indisponível, repetir a mesma combinação desperdiça tentativa. Trocar qualquer coisa pode furar política, qualidade ou orçamento. O **Fallback** é a alternativa elegível para executar uma Task quando a combinação preferencial falha ou fica indisponível.

O Fallback muda apenas a dimensão necessária e nunca contorna `policy`, `quality`, `permissions`, `privacy` ou `budget`. A escolha usa o catálogo do Harness filtrado pela política antes de qualquer decisão. Sem alternativa elegível, o Run termina sem iniciar novo processo, com o impedimento registrado. O limite de tentativas é de política, não de dinheiro.

```text
combinação preferencial falha
  → taxonomia identifica a causa e a dimensão permitida
  → próxima alternativa elegível dentro da política
  → sem alternativa: Run termina bloqueado com motivo registrado
```

O Fallback depende da [Taxonomia de Fallback](#taxonomia-de-fallback) para classificar a causa. Ele aparece no custo do Run: tentativas em Fallback somam no [Custo por Entrega aceita](cost-and-metrics.md#custo-por-entrega-aceita).

## <a id="taxonomia-de-fallback"></a>Taxonomia de Fallback

Sem causas fechadas, cada camada inventa um motivo e um texto do agente pode orientar troca indevida. A **Taxonomia de Fallback** é o catálogo público, fechado e versionado das nove causas determinísticas de Fallback.

O catálogo define as dimensões que cada causa pode trocar (`model`, `provider`, `effort`, `runner`, `harness`) e as restrições que nenhum Fallback pode contornar (`policy`, `quality`, `permissions`, `privacy`, `budget`). Autorização inválida encerra sem Fallback. A classificação lê apenas códigos, estados, status e eventos estruturados de listas fechadas. Texto livre do agente é ignorado como evidência. A API pública expõe [`classifyFallbackCause`](../reference/core/failures-fallback.md#classifyFallbackCause) e [`FALLBACK_TAXONOMY`](../reference/core/failures-fallback.md#FALLBACK_TAXONOMY).

```ts
import { classifyFallbackCause } from "@software-factory/core";

const fallback = classifyFallbackCause({
  environment: { capacityDenied: true },
});
console.log(fallback?.cause, fallback?.allowedDimensions, fallback?.restrictions);
```

<details>
<summary>Detalhe: as nove causas e suas dimensões</summary>

| Causa | Dimensões que o Fallback pode trocar |
|---|---|
| `quota-exhausted` | `provider`, `model` |
| `model-unavailable` | `model` |
| `temporary-limit` | `provider`, `model` |
| `api-failure` | `provider` |
| `runner-saturation` | `runner` |
| `harness-failure` | `model`, `harness` |
| `insufficient-context` | `model`, `harness` |
| `inadequate-result` | `effort`, `model` |
| `invalid-authorization` | nenhuma; encerra sem Fallback |

A precedência é: autorização inválida, saturação de Runner, falha de API, modelo indisponível, cota esgotada, limite temporário, contexto insuficiente, falha de Harness e resultado inadequado. O resultado guarda versão da taxonomia, causa, dimensões permitidas, restrições, evidências e resumo sanitizado. O evento `model.failed` leva a causa e a evidência sem segredos.

</details>

A Taxonomia de Fallback orienta o [Fallback](#fallback) e separa a [Falha de ambiente](#falha-de-ambiente) da [Falha funcional](#falha-funcional).

## <a id="escolha-pelo-historico"></a>Escolha pelo histórico

Na primeira tentativa de um Run, modelos com o mesmo esforço são ordenados pelo custo por Entrega aceita que tiveram neste projeto e nesta Task. A conta segue o trabalho até o fim: Fallback e Rework são cobrados do modelo que começou.

O histórico só vale quando cada concorrente tem 5 trabalhos encerrados com custo conhecido. Antes disso, a ordem padrão continua. A política, o orçamento e a cota filtram antes, e o esforço nunca muda por causa do histórico.

Para dar amostra a um modelo novo, fixe-o em alguns Runs. Veja o que pesou em cada Run na aba Tentativas do painel ou em `run show`. A regra completa está no [ADR 0087](../adr/0087-selecao-por-custo-de-entrega.md).

## <a id="fallback-por-causa"></a>Fallback por causa

Saber a causa não basta. A seleção precisa obedecer a ela, ou a troca fura política, permissões ou orçamento.

No **Fallback por causa**, a seleção recebe a causa e as dimensões da tentativa anterior. Ela troca apenas as dimensões que a Taxonomia de Fallback permite. As demais ficam travadas. Sem alternativa elegível, o Run termina bloqueado.

```ts
import { type SelectionFallbackContext } from "@software-factory/core";

const fallback: SelectionFallbackContext = {
  cause: "model-unavailable",
  previous: {
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    effort: "medium",
  },
};
console.log(fallback.cause, fallback.previous.model);
```

O tipo é [`SelectionFallbackContext`](../reference/core/admission.md#SelectionFallbackContext). Ele entra em [`selectExecution`](../reference/core/admission.md#selectExecution). Para `model-unavailable`, só o modelo muda. A `quota-exhausted` nunca repete o provedor. Os demais filtros da seleção continuam valendo, inclusive orçamento, cota e tentativas.

<details>
<summary>Detalhe: sem alternativa elegível o Run termina bloqueado</summary>

O Orchestrator grava a decisão recusada no evento `selection.decided` e bloqueia o Run com motivo `fallback-blocked`. Autorização inválida usa o motivo `invalid-authorization`. O evento `fallback.blocked` registra a causa e as rejeições. Nenhuma tentativa é reservada e nenhum processo do Harness inicia. Uma [Resposta humana](context-and-recovery.md#resposta-humana) posterior cria novo Run. O comando `run selection` mostra a causa e a escolha, sem segredos.

</details>

A saturação de Runner tem um fluxo próprio, o [Fallback por saturação do Runner](#fallback-por-saturacao-do-runner).

## <a id="fallback-por-saturacao-do-runner"></a>Fallback por saturação do Runner

O Runner de um Run ativo satura. O modelo está bom, mas a máquina não consegue continuar.

No **Fallback por saturação do Runner**, só o Runner muda. O Orchestrator escolhe outro Runner elegível e transfere o Run ativo para ele. Modelo, provedor, esforço e Harness continuam os mesmos.

```text
Run ativo falha por runner-saturation
  → seleção exclui o Runner saturado
  → transferência libera Oferta e Reservas antigas e avança o Fencing token
  → novo Runner confirma a Oferta antes de criar runtime
  → sem Runner elegível: Run termina bloqueado sem novo processo
```

A escolha é feita por [`selectRunnerFallbackExecution`](../reference/core/admission.md#selectRunnerFallbackExecution). Ela aplica ao novo Runner os mesmos filtros de um claim comum.

<details>
<summary>Detalhe: transferência transacional</summary>

A transferência acontece em uma única transação. Ela valida o Run ativo, o detentor anterior e o token. Ela reserva de novo os recursos compartilhados no novo escopo e preserva o histórico de tentativas. O detentor antigo recebe o aviso de transferência e para. Suas escritas posteriores são recusadas pelo token antigo. O resultado tem o tipo [`RunnerSaturationTransferOutcome`](../reference/store/store.md#RunnerSaturationTransferOutcome).

</details>

A [Reatribuição](capacity.md#reatribuicao) trata outro caso: o Run órfão, cujo detentor sumiu. Aqui o detentor está ativo e há uma causa classificada. Por isso a transferência não depende da política de Reatribuição. O novo Runner passa pela mesma [Oferta](capacity.md#oferta) e pelo mesmo [Fencing token](capacity.md#fencing-token).

## <a id="falha-de-ambiente"></a>Falha de ambiente

Uma falha sob pressão de CPU, memória ou disco, perda de host ou Runner saturado não é defeito do código. Contá-la como regressão funcional distorce a qualidade. Uma **Falha de ambiente** é a falha atribuída a evidências determinísticas do período do Run, como pressão de recurso, perda de host ou heartbeat, rede ou Runner saturado.

A Falha de ambiente é distinta de cota, harness, autorização, [Falha de política](#falha-de-politica) e [Falha funcional](#falha-funcional). Ela não incrementa regressão funcional e orienta retry e Fallback por causa. A classificação usa o estágio de capacidade do período, eventos estruturados, perda de host ou heartbeat, eventos de modelo e resultado de verificações. Ela nunca usa texto livre do agente como evidência. A categoria `environment` cobre pressão, perda de host, heartbeat, rede e saturação. A API pública expõe [`classifyRunFailure`](../reference/core/failures-fallback.md#classifyRunFailure).

```json
{
  "category": "environment",
  "cause": "resource-pressure",
  "functionalRegression": false,
  "retryable": true,
  "fallback": {
    "dimension": "runner",
    "reason": "environment:resource-pressure"
  },
  "fallbackTaxonomy": {
    "taxonomyVersion": 1,
    "cause": "runner-saturation",
    "fallbackAllowed": true,
    "allowedDimensions": ["runner"]
  }
}
```

<details>
<summary>Detalhe: precedência e categorias de falha</summary>

A precedência da classificação é autorização, política, ambiente, cota, harness e funcional. [Cota](cost-and-metrics.md#cota) esgotada vem de evento de modelo estruturado com motivo `quota`. Harness cobre falha do processo, timeout e empacotamento de contexto. Autorização cobre escrita recusada e autorização recusada. Funcional fica quando não há evidência determinística das categorias anteriores. A classificação é feita pelo Orchestrator na transição terminal e emite `run.failure-classified` de forma idempotente.

</details>

A Falha de ambiente alimenta as [Métricas de entrega e confiabilidade](cost-and-metrics.md#metricas-de-entrega-e-reliabilidade). Ela contrasta com a [Falha funcional](#falha-funcional).

## <a id="falha-de-politica"></a>Falha de política

A IntraCode às vezes bloqueia um Run por uma regra sua. Contar isso como defeito do código distorce a qualidade.

Uma **Falha de política** é um bloqueio determinístico por uma destas regras: Implement pausado, [Limite de tentativas de Rework](delivery.md#limite-de-tentativas-de-rework) esgotado ou limite de [Reatribuição](capacity.md#reatribuicao). Ela entra na categoria `authorization` com causa `policy`. Ela não gera retry nem Fallback e não conta como regressão funcional.

```ts
import { classifyRunFailure } from "@software-factory/core";

const failure = classifyRunFailure({
  status: "blocked",
  reason: "rework-limit-exhausted",
});
console.log(failure?.category, failure?.cause, failure?.retryable);
// authorization policy false
```

O exemplo usa [`classifyRunFailure`](../reference/core/failures-fallback.md#classifyRunFailure).

## <a id="falha-funcional"></a>Falha funcional

Sem separar a falha sem evidência de ambiente, qualquer defeito de teste ou verificação some no ruído de infraestrutura. Uma **Falha funcional** é a falha sem evidência determinística de ambiente, cota, harness, autorização ou política.

A Falha funcional é contabilizada como regressão funcional em separado das falhas de ambiente. Verificação reprovada, artefato obrigatório não verificado e motivo funcional sem categoria anterior entram aqui. Ela não vira retry automático nem Fallback. O campo `functionalRegression` fica verdadeiro e a categoria é `functional`.

```json
{
  "category": "functional",
  "cause": "verification",
  "functionalRegression": true,
  "retryable": false,
  "fallback": null
}
```

A Falha funcional fecha a classificação de falhas e alimenta as [Métricas de entrega e confiabilidade](cost-and-metrics.md#metricas-de-entrega-e-reliabilidade). O próximo passo é entender [Missões, custo e métricas](cost-and-metrics.md#missao).
