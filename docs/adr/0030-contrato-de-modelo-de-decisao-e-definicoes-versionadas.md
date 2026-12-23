# Contrato próprio de Modelo de decisão e definições versionadas

O PRD exige uma interface própria para Jev, OpenAI Decisions e Gemini Decisions, com
definições de pergunta, alternativas, limiares e versão persistidas e imutáveis, além de
recomendações que nunca autorizam efeito por si sós. Este ADR registra o contrato do
Modelo de decisão no domínio compartilhado (`@software-factory/core`), a persistência e
o versionamento das definições no Orchestrator e o contrato de adapter, preservando a
autoridade do Orchestrator conforme os ADRs 0001, 0002 e 0003.

## Entrada sanitizada

O contrato define `DecisionModelInput` (`version: 1`, `kind: "decision-input"`) composto
apenas por fatos permitidos:

- **Ticket**: `ref`, `title`, `body` (opcional, limitado a 2.000 caracteres) e `labels`;
- **Run**: `id`, `task`, `status`, `priority`, `modelTier`, `requirements`
  (`diskMb`, `memoryMb`, `cpuCores`), `baseRef` e `baseCommit`;
- **Projeto**: `id`, `name`, `baseBranch`, `autonomy`, `allowedModels` e `maxAttempts`
  (extraídos da política do projeto, nunca a política bruta).

`sanitizeDecisionModelInput` descarta qualquer chave fora dessa lista — inclusive
`conversation`, `messages`, `prompt`, `transcript`, `credentials`, `token`, `apiKey` e
`secrets` —, redige padrões de segredo nos textos permitidos pelo mesmo mecanismo de
`redactSensitiveText` usado no restante da IntraCode e trunca textos longos.
`validateDecisionModelInput` recusa chaves inesperadas ou proibidas, segredos e formas
inválidas; `decisionModelInputChecksum` dá um SHA-256 determinístico para auditoria. O
prompt completo do Run e a conversa do Harness nunca entram na entrada.

## Definição versionada

Uma definição é uma pergunta fechada com alternativas discretas e limiares:

- `id`: identificador estável da definição;
- `title` e `description` opcionais;
- `question`: enunciado não vazio da pergunta fechada;
- `alternatives`: pelo menos duas alternativas com `id` e `label` únicos e opcionais
  `description`; respostas são apenas o `id` discreto da alternativa;
- `thresholds`: limiares nomeados com `metric`, `operator` (`>=`, `>`, `<=`, `<`, `==`) e
  `value` finito; limiares com métrica `confidence` são aplicados na validação da saída,
  e os demais ficam versionados como política para adapters e etapas seguintes;
- `version`: inteiro positivo sequencial, atribuído na persistência;
- `hash`: SHA-256 do payload canônico com `id`, `version`, `title`, `description`,
  `question`, `alternatives` e `thresholds`.

`buildDecisionModelDefinition` cria a versão com hash; `validateDecisionModelDefinition`
recusa hash divergente, definição malformada, alternativas duplicadas, limiares inválidos
e conteúdo sensível. `planDecisionDefinitionVersion` concentra a regra determinística de
versionamento:

- conteúdo idêntico ao da última versão retorna a versão existente (idempotente);
- qualquer mudança de pergunta, alternativas, limiares ou metadados cria a próxima
  versão (`latest + 1`), preservando as anteriores;
- pedir explicitamente uma versão existente com conteúdo diferente é conflito
  (`version-conflict`): versões são imutáveis, inclusive após uso;
- a versão explícita precisa ser a próxima (`latest + 1`, ou `1` quando ainda não há versões).

## Saída estruturada e validação

O adapter devolve uma saída estruturada com `definitionId`, `definitionVersion`,
`definitionHash`, `model` (`{ id, version }`), `recommendedAlternative`, `confidence` e
`justification` curta. `validateDecisionModelOutput` recusa:

- campos ausentes, tipos inválidos ou chaves inesperadas;
- `definitionId`, `version` ou `hash` divergentes da definição usada;
- alternativa desconhecida ou resposta ambígua/múltipla;
- confiança fora de `[0, 1]` ou abaixo de um limiar de `confidence`;
- justificativa vazia ou acima de 280 caracteres;
- chaves de raciocínio privado (`reasoning`, `chainOfThought`, `transcript`, entre
  outras) e padrões de segredo, sem ecoar o valor recusado nas mensagens.

A recomendação validada carrega literalmente `advisoryOnly: true` e
`authorizesEffect: false`. Ela nunca altera seleção, admissão, autorização, execução ou
Limpeza: o Orchestrator continua sendo a única autoridade (ADR 0003). Mesmo quando um
modelo estiver ativo em etapa posterior, a recomendação só pode ser aplicada dentro da
política do projeto; nenhum resultado de modelo autoriza efeito por si só.

## Contrato de adapter e adapter fixture

`DecisionModelAdapter` expõe `model` (`{ id, version }`) e `recommend(request)`.
`request` contém somente a `definition` validada e o `input` sanitizado; o adapter não
recebe a conversa nem segredos. `prepareDecisionModelRequest` sanitiza/valida a entrada e
a definição antes de chamar o adapter; `evaluateDecisionModel` chama o adapter e aplica a
mesma validação de saída para todos os provedores.

`createFixtureDecisionModelAdapter` implementa o contrato em `@software-factory/core`
para testes herméticos: propaga automaticamente `definitionId`, `definitionVersion`,
`definitionHash` e a identidade/versão do modelo, e permite injetar respostas válidas ou
inválidas sem rede nem credenciais. Os adapters Jev, OpenAI Decisions e Gemini Decisions
(ticket #61) implementam exatamente esse contrato e podem ser trocados sem mudar o
Orchestrator.

## Persistência, API e CLI

A tabela `decision_definitions` guarda cada versão (`UNIQUE (definition_id, version)` e
`UNIQUE (definition_id, hash)`): `definition_id`, `version`, `hash`, `title`,
`description`, `question`, `alternatives`/`thresholds` em `jsonb`, `used_at` e
`created_at`. `FactoryStore.createDecisionDefinition` usa transação com advisory lock por
`definition_id`, delega a regra a `planDecisionDefinitionVersion` e só insere novas
versões — não existe atualização de conteúdo; `markDecisionDefinitionUsed` apenas grava
`used_at` na primeira utilização. Eventos `decision-definition.recorded` guardam apenas
`definitionId`, `version` e `hash`, sem o texto da definição.

- `POST /api/decision-definitions` cadastra conteúdo (e versão opcional): `201` ao criar,
  `200` quando idempotente, `400` para definição inválida/segredo (inclusive segredos do
  ambiente), `409` para conflito de versão imutável ou versão explícita que pule a próxima;
- `GET /api/decision-definitions` lista versões (`id`/`definitionId`, `latest`, `limit`);
- `GET /api/decision-definitions/:id` devolve a última versão e
  `GET /api/decision-definitions/:id/versions/:version` a versão exata;
- `POST /api/decision-definitions/:id/versions/:version/validate` valida uma saída
  estruturada contra a definição persistida: `200` com recomendação advisory e
  `usedAt`, `422` com motivos sem ecoar valores sensíveis, `404` para versão ausente.
  A validação usa os mesmos `knownSecrets` do ambiente. O evento
  `decision-recommendation.validated` registra apenas definição, modelo, alternativa,
  confiança e os marcadores advisory, sem justificativa, entrada ou segredo.

A CLI expõe o mesmo caminho:

- `bun run sf -- decision-definition register --file PATH [--version N] [--json]`
  (alias `decision-model register`);
- `bun run sf -- decision-definitions [--id ID] [--latest] [--json]`
  (`decision-definition list`/`decision-model list`);
- `bun run sf -- decision-definition show ID [--version N] [--json]`
  (`decision-model show`).

## Verificação

`bun run check` cobre contrato, hash, validação de definição, sanitização de entrada,
validação de saída, versão/hash, imutabilidade, ausência de segredos, adapter fixture e
API/CLI. `bun run test:pilot` cadastra definições via CLI, consulta versões via API/CLI,
comprova idempotência, criação de nova versão, conflito de versão usada, validação de
saída válida/inválida, ausência de segredos em respostas, eventos e linhas persistidas, e
que a recomendação não altera nenhum Run.

## Limites

Adapters reais (Jev, OpenAI Decisions e Gemini Decisions), Modo de observação,
avaliação com casos históricos e ativação explícita pertencem aos tickets #61, #62, #63 e
#65. Este ADR fixa o contrato e a persistência imutável que essas fatias consomem.
