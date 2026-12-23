# Configurar um Modelo de decisão

Você registra uma Definição de Modelo de decisão imutável, cria um Conjunto de casos históricos, executa uma Avaliação histórica, acompanha o Modo de observação e ativa a versão avaliada. Ao final, a Ativação de Modelo de decisão está registrada com a Avaliação registrada correspondente.

## Antes de começar

- O projeto consumidor está cadastrado e existem Runs terminais do projeto para formar o Conjunto de casos históricos. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md).
- Você entende [Definição de Modelo de decisão](../learn/decisions.md#definicao-de-modelo-de-decisao), [Recomendação](../learn/decisions.md#recomendacao), [Modo de observação](../learn/decisions.md#modo-de-observacao) e [Avaliação histórica](../learn/decisions.md#avaliacao-historica).
- Você entende [Conjunto de casos históricos](../learn/decisions.md#conjunto-de-casos-historicos), [Avaliação registrada](../learn/decisions.md#avaliacao-registrada), [Ativação de Modelo de decisão](../learn/decisions.md#ativacao-de-modelo-de-decisao) e [Fallback](../learn/decisions.md#fallback).
- O Orchestrator tem um adapter de Modelo de decisão configurado. Sem adapter, a IntraCode opera apenas com regras determinísticas.

## Passos

### 1. Configure o adapter no ambiente do Orchestrator

Escolha um provedor e informe modelo e versão. Para um teste local sem rede, use `fixture`; para produção, use `jev`, `openai-decisions` ou `gemini-decisions` com a credencial correspondente. As variáveis disponíveis estão em [Ambiente e configuração](../reference/environment.md).

```sh
export FACTORY_DECISION_MODEL_PROVIDER=fixture
export FACTORY_DECISION_MODEL_ID=fixture-decision-model
export FACTORY_DECISION_MODEL_VERSION=1.0.0
export FACTORY_DECISION_MODEL_COST_PER_CALL_USD=0.0025
```

Reinicie o Orchestrator depois de alterar o ambiente. Em produção, a credencial fica apenas no ambiente do Orchestrator e viaja em cabeçalho HTTP; ela nunca entra em eventos, artefatos ou respostas.

### 2. Registre a Definição de Modelo de decisão

A definição é uma pergunta fechada com alternativas discretas, limiares e hash imutável. Salve o conteúdo em um arquivo JSON.

```json
{
  "id": "esforco-ticket",
  "title": "Escolha de esforço",
  "description": "Recomenda o esforço para um ticket.",
  "question": "Qual esforço é adequado para este ticket?",
  "alternatives": [
    {
      "id": "low",
      "label": "Baixo",
      "description": "Mudança pequena e local."
    },
    {
      "id": "medium",
      "label": "Médio"
    },
    {
      "id": "high",
      "label": "Alto",
      "description": "Mudança ampla ou de maior risco."
    }
  ],
  "thresholds": [
    {
      "id": "min-confidence",
      "metric": "confidence",
      "operator": ">=",
      "value": 0.6,
      "description": "Confiança mínima."
    }
  ]
}
```

Salve como `definicao-esforco.json` e registre:

```sh
bun run sf -- decision-definition register --file definicao-esforco.json --json
bun run sf -- decision-definitions --id esforco-ticket --json
bun run sf -- decision-definition show esforco-ticket --version 1
```

O registro cria a versão `1` com hash SHA-256. Reenviar conteúdo idêntico é idempotente. Mudar a pergunta, as alternativas ou os limiares cria a próxima versão; versões usadas são imutáveis. O contrato completo está em [`DecisionModelDefinition`](../reference/core/decisions.md#DecisionModelDefinition).

### 3. Crie o Conjunto de casos históricos

O conjunto é versionado e imutável. Ele extrai fatos permitidos de Runs terminais reais e redige segredos. Informe os identificadores de Runs terminais do projeto.

```json
{
  "id": "esforco-historico",
  "title": "Casos históricos de esforço",
  "description": "Amostra sanitizada de Runs terminais do projeto.",
  "runIds": ["RUN_TERMINAL_1", "RUN_TERMINAL_2"]
}
```

Salve como `casos-historicos.json` e registre:

```sh
bun run sf -- historical-case-set create --file casos-historicos.json --json
bun run sf -- historical-case-sets --id esforco-historico --json
bun run sf -- historical-case-set show esforco-historico --version 1
```

Troque `RUN_TERMINAL_1` e `RUN_TERMINAL_2` por Runs reais no estado terminal. Runs ativos, inexistentes ou duplicados são recusados. O conjunto e o hash ficam em [`HistoricalCaseSet`](../reference/core/decision-evaluation.md#HistoricalCaseSet).

### 4. Execute e compare a Avaliação histórica

A avaliação executa a definição sobre o conjunto e registra o resultado por caso, a concordância, o custo e a latência. Ela é advisory e não altera Runs.

```sh
bun run sf -- decision-evaluation run \
  --set esforco-historico \
  --set-version 1 \
  --definition esforco-ticket \
  --definition-version 1 \
  --json

bun run sf -- decision-evaluations --set esforco-historico --json
bun run sf -- decision-evaluation compare --set esforco-historico --json
```

Guarde o `EVALUATION_ID` retornado. Para comparar outro modelo ou versão, execute novamente com `--model ID@VERSION` e compare o mesmo conjunto. O resultado segue [`DecisionEvaluationResult`](../reference/core/decision-evaluation.md#DecisionEvaluationResult).

### 5. Ative o Modo de observação

O Modo de observação acompanha Runs sem alterar seleção, autorização, execução nem Limpeza.

```sh
bun run sf -- decision-observation configure \
  --project exemplo \
  --definition esforco-ticket \
  --version 1 \
  --json

bun run sf -- decision-observation show --project exemplo
bun run sf -- decision-observations --project exemplo --json
bun run sf -- decision-observation metrics --project exemplo --json
bun run sf -- decision-observation disable --project exemplo
```

Cada Run do projeto ganha um registro em [`DecisionObservationRecord`](../reference/core/decision-evaluation.md#DecisionObservationRecord). Falha, timeout ou resposta inválida do adapter degradam para o determinístico com motivo registrado; veja [Taxonomia de Fallback](../learn/decisions.md#taxonomia-de-fallback).

### 6. Ative explicitamente a versão avaliada

A Ativação de Modelo de decisão exige uma Avaliação registrada da mesma definição, versão, hash e modelo. A recomendação influencia a seleção somente dentro da política do projeto.

```sh
bun run sf -- decision-activation activate \
  --project exemplo \
  --definition esforco-ticket \
  --version 1 \
  --evaluation EVALUATION_ID \
  --decided-by operador \
  --reason "Avaliação histórica aprovada" \
  --json

bun run sf -- decision-activation show --project exemplo
bun run sf -- decision-activation disable --project exemplo
```

Troque `EVALUATION_ID` pelo identificador retornado no passo 4. O vínculo ativo fica em [`DecisionActivationConfig`](../reference/core/decisions.md#DecisionActivationConfig). Ativação sem avaliação, com avaliação divergente ou com segredo é recusada e auditada. Garanta que `allowedModels` aceite um modelo elegível para o tier recomendado.

## Resultado completo

O fluxo abaixo registra a definição, cria o conjunto com dois Runs terminais, avalia, observa e ativa a versão avaliada.

```sh
export FACTORY_DECISION_MODEL_PROVIDER=fixture
export FACTORY_DECISION_MODEL_ID=fixture-decision-model
export FACTORY_DECISION_MODEL_VERSION=1.0.0
export FACTORY_DECISION_MODEL_COST_PER_CALL_USD=0.0025
# Reinicie o Orchestrator para ler o ambiente.

cat > definicao-esforco.json <<'JSON'
{
  "id": "esforco-ticket",
  "title": "Escolha de esforço",
  "description": "Recomenda o esforço para um ticket.",
  "question": "Qual esforço é adequado para este ticket?",
  "alternatives": [
    { "id": "low", "label": "Baixo", "description": "Mudança pequena e local." },
    { "id": "medium", "label": "Médio" },
    { "id": "high", "label": "Alto", "description": "Mudança ampla ou de maior risco." }
  ],
  "thresholds": [
    { "id": "min-confidence", "metric": "confidence", "operator": ">=", "value": 0.6, "description": "Confiança mínima." }
  ]
}
JSON

bun run sf -- decision-definition register --file definicao-esforco.json --json
bun run sf -- decision-definitions --id esforco-ticket --latest --json

cat > casos-historicos.json <<'JSON'
{
  "id": "esforco-historico",
  "title": "Casos históricos de esforço",
  "description": "Amostra sanitizada de Runs terminais do projeto.",
  "runIds": ["RUN_TERMINAL_1", "RUN_TERMINAL_2"]
}
JSON

bun run sf -- historical-case-set create --file casos-historicos.json --json

bun run sf -- decision-evaluation run \
  --set esforco-historico \
  --set-version 1 \
  --definition esforco-ticket \
  --definition-version 1 \
  --json

# Copie o id retornado para a variável.
EVALUATION_ID="cole-o-id-da-avaliacao"

bun run sf -- decision-evaluation show "$EVALUATION_ID" --json
bun run sf -- decision-evaluation compare --set esforco-historico --json

bun run sf -- decision-observation configure \
  --project exemplo \
  --definition esforco-ticket \
  --version 1 \
  --json

bun run sf -- decision-activation activate \
  --project exemplo \
  --definition esforco-ticket \
  --version 1 \
  --evaluation "$EVALUATION_ID" \
  --decided-by operador \
  --reason "Avaliação histórica aprovada" \
  --json

bun run sf -- decision-activation show --project exemplo
bun run sf -- decision-observation metrics --project exemplo --json
```

Troque os dois identificadores de `RUN_TERMINAL_*` por Runs terminais reais antes de executar.

<details>
<summary>Ver formato resumido da avaliação e da ativação</summary>

`decision-evaluation show EVALUATION_ID --json` inclui a identidade da definição, do conjunto e do modelo, o resumo e os casos:

```json
{
  "id": "00000000-0000-0000-0000-000000000000",
  "definition": {
    "id": "esforco-ticket",
    "version": 1,
    "hash": "0000000000000000000000000000000000000000000000000000000000000000"
  },
  "caseSet": {
    "id": "esforco-historico",
    "version": 1,
    "hash": "1111111111111111111111111111111111111111111111111111111111111111"
  },
  "model": {
    "id": "fixture-decision-model",
    "version": "1.0.0"
  },
  "advisoryOnly": true,
  "authorizesEffect": false,
  "summary": {
    "totalCases": 2,
    "recommendedCases": 2,
    "failedCases": 0,
    "failuresByReason": {}
  }
}
```

`decision-activation show --project exemplo` mostra se há uma ativação válida e o vínculo com a Avaliação registrada:

```text
Ativação de Modelo de decisão exemplo: ativa · definição esforco-ticket v1 · avaliação 00000000-0000-0000-0000-000000000000 · modelo fixture-decision-model@1.0.0 · decidido por operador
```

Os identificadores e hashes são ilustrativos; o formato exato vem da API e do CLI.

</details>
