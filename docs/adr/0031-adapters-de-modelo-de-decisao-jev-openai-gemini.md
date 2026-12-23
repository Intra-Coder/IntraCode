# Adapters de Modelo de decisão: Jev, OpenAI Decisions e Gemini Decisions

O contrato próprio de Modelo de decisão do [ADR 0030](0030-contrato-de-modelo-de-decisao-e-definicoes-versionadas.md)
já define entrada sanitizada, definição versionada, saída estruturada advisory e o adapter
fixture. Este ADR registra os adapters reais para Jev, OpenAI Decisions e Gemini Decisions,
selecionáveis por configuração sem alterar o Orchestrator nem sua autoridade
([ADR 0003](0003-autoridade.md)).

## Pacote e contrato comum

Os adapters vivem no pacote deep-module `@software-factory/decisions` (`packages/decisions`),
que depende apenas de `@software-factory/core` e expõe:

- `createJevDecisionModelAdapter(options)`;
- `createOpenAIDecisionsAdapter(options)`;
- `createGeminiDecisionsAdapter(options)`;
- `parseDecisionModelAdapterConfig`, `resolveDecisionModelAdapterConfig`,
  `createDecisionModelAdapterFromConfig`, `resolveDecisionModelAdapter` e
  `createDecisionModelAdapterFromEnv`;
- o tipo `DecisionModelHttpAdapterOptions` (`model`, `apiKey`, `baseUrl`, `timeoutMs`, `fetch`
  opcional para testes, `knownSecrets` opcional, `cost` opcional e `costPerCallUsd` opcional).

Todos implementam exatamente `DecisionModelAdapter` de `@software-factory/core`: expõem
`model` (`{ id, version }`) e `recommend(request)` recebendo `{ definition, input }`. O
Orchestrator não conhece provedor, URL, cabeçalho nem credencial; trocar de provedor é trocar a
configuração do adapter. O Modo de observação (#62), a avaliação histórica (#63) e a ativação
explícita (#65) consomem esse mesmo contrato sem ramificar por provedor.

## Entrada sanitizada e credenciais

Antes de montar qualquer corpo HTTP, cada adapter reaplica `prepareDecisionModelRequest` usando
como `knownSecrets` a própria credencial e segredos extras configurados. O corpo enviado contém
somente `model` (`{ id, version }`), a definição validada (com `id`, `version` e `hash`) e a
entrada sanitizada. Conversa, prompt completo, transcrição, chaves proibidas e segredos são
descartados ou redigidos pelo mesmo mecanismo do restante da IntraCode. Se uma credencial
configurada ainda aparecer no payload serializado, o adapter bloqueia o envio e devolve falha
explícita sem requisitar o provedor.

Credenciais ficam apenas na configuração/ambiente do adapter e viajam em cabeçalho HTTP — nunca
no corpo, na URL ou em logs. `baseUrl` com usuário/senha embutidos é recusada. Os adapters não
registram eventos, artefatos nem logs; mensagens de falha são genéricas e nunca ecoam o corpo da
resposta, a credencial ou o conteúdo recusado.

## Contratos HTTP dos provedores

| Provedor | Requisição | Credencial | Extração da resposta |
|---|---|---|---|
| Jev | `POST {baseUrl}/v1/decisions` com `{ model, definition, input }` (padrão `https://api.jev.dev`) | `Authorization: Bearer <apiKey>` | objeto `decision` (ou raiz) com `recommendedAlternative`, `confidence` e `justification` |
| OpenAI Decisions | `POST {baseUrl}/responses` no formato Responses API, com instrução estática, payload JSON em `input[user]`, `text.format.type = "json_object"` e `metadata` com definição/modelo (padrão `https://api.openai.com/v1`) | `Authorization: Bearer <apiKey>` | `output_text` ou `output[].content[].text` contendo o JSON da recomendação |
| Gemini Decisions | `POST {baseUrl}/models/{modelId}:generateContent` com `contents[0].parts[0].text` contendo o JSON `{ model, definition, input }` e `generationConfig.responseMimeType = "application/json"` (padrão `https://generativelanguage.googleapis.com/v1beta`) | `x-goog-api-key: <apiKey>` | `candidates[0].content.parts[].text` contendo o JSON da recomendação |

Os formatos são contratos de borda do adapter; nenhum teste hermético acessa a rede externa.
Servidores stub locais (`127.0.0.1`) exercitam os três formatos e o adapter fixture cobre o mesmo
contrato sem HTTP.

## Propagação e validação de definição e modelo

A definição validada (identificador, versão e hash SHA-256) e a identidade/versão do modelo
configurado são enviadas na requisição e propagadas na saída. O provedor precisa devolver
explicitamente `definitionId`, `definitionVersion`, `definitionHash` e `model` (`id` e
`version`); o adapter **não sintetiza** campos ausentes — resposta sem identidade é rejeitada
como `invalid-response` (`outputReasons: ["missing-field"]`). `evaluateDecisionModel` aplica a
mesma `validateDecisionModelOutput` para todos os provedores e ainda exige que
`recommendation.model` coincida com `adapter.model`: campos ausentes, versão/hash divergentes,
alternativa desconhecida, limiar violado, campo privado ou identidade de modelo diferente
produzem falha explícita `invalid-response` com os motivos de validação.

## Falhas explícitas e degradação determinística

`@software-factory/core` ganha `DecisionModelAdapterError` e `DecisionModelFailureReason` com
quatro motivos normalizados, todos com `outputReasons` e mensagem sanitizada:

- `timeout` (retryable): prazo configurado esgotado via `AbortController` e corrida de timeout
  entre conexão e leitura do corpo;
- `unavailable` (retryable): erro de rede/conexão recusada ou HTTP `502`/`503`/`504`;
- `api-error` (não retryable em `4xx`, retryable em `429`/`5xx`): demais respostas HTTP não-2xx,
  sem ler ou ecoar o corpo;
- `invalid-response` (não retryable): JSON inválido, envelope ausente, payload malformado ou
  saída que não passa na validação contra a definição/modelo.

`evaluateDecisionModel` não lança erro para falha de provedor: retorna
`{ ok: false, reasons, errors, failure: { reason, retryable, status, message, outputReasons } }`.
Assim o Modo de observação e a ativação degradam para regras determinísticas sem interromper o
Run, registrando apenas o motivo e a identidade da definição/modelo, sem segredos. Erros de
contrato na preparação da entrada/definição continuam sendo erro de programação do chamador.

## Configuração

`resolveDecisionModelAdapterConfig(env)` lê apenas ambiente/configuração e devolve `null` quando
o provedor não está configurado, permitindo que a IntraCode opere só com regras determinísticas.
Variáveis principais:

- `FACTORY_DECISION_MODEL_PROVIDER`: `jev`, `openai-decisions`, `gemini-decisions` (aliases
  `openai`/`gemini`) ou `fixture`;
- `FACTORY_DECISION_MODEL_ID` e `FACTORY_DECISION_MODEL_VERSION`;
- `FACTORY_DECISION_MODEL_API_KEY` ou chaves específicas `FACTORY_JEV_API_KEY`,
  `FACTORY_OPENAI_API_KEY` e `FACTORY_GEMINI_API_KEY`;
- `FACTORY_DECISION_MODEL_BASE_URL` ou URLs específicas do provedor para stubs/endpoints locais;
- `FACTORY_DECISION_MODEL_TIMEOUT_MS` (padrão 30 s, máximo 10 min);
- `FACTORY_DECISION_MODEL_COST_PER_CALL_USD` (custo opcional por chamada reportado em
  avaliações, observação e ativação) e `cost`/`costPerCallUsd` nas opções do adapter, expostos
  como `adapter.cost`/`adapter.costPerCallUsd` sem alterar o contrato de recomendação.

`createDecisionModelAdapterFromConfig` valida o objeto de configuração e cria o adapter
correspondente; `resolveDecisionModelAdapter(env, options)` devolve resultado explícito (adapter
ou `null` quando ausente/inválido) sem ecoar credenciais e propaga `knownSecrets`/custo para os
adapters; `createDecisionModelAdapterFromEnv` é o
atalho que lança em configuração inválida. Para `fixture`, a seleção vem de `options.fixture.select`,
usando o mesmo contrato do adapter fixture de `@software-factory/core`.

## Verificação

`bun run check` cobre, com servidores stub locais e o adapter fixture, respostas válidas,
inválidas (JSON malformado e alternativa desconhecida), timeout, indisponibilidade (rede e 503),
erro de API, divergência de versão/hash/modelo, sanitização da entrada, ausência de credenciais no
corpo/erros e seleção/troca de provedor por configuração. Nenhum teste usa rede externa ou
credencial real.

## Limites

Modo de observação (#62), avaliação com casos históricos (#63) e ativação explícita (#65)
pertencem aos tickets seguintes. Este ADR fixa os adapters e a configuração; o Orchestrator
continua sendo a única autoridade e nenhuma recomendação de modelo autoriza efeito por si só.
