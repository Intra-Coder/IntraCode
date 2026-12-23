# Ativação explícita de versão avaliada e recomendação dentro da política

O Modo de observação ([ADR 0034](0034-modo-de-observacao-e-historico-auditavel.md)) e a
avaliação histórica ([ADR 0033](0033-avaliacao-historica-sanitizada-e-comparacao-de-modelos.md))
não influenciam seleção. Este ADR registra a ativação explícita de uma versão de Modelo de
decisão já avaliada (#65): a decisão humana referenciada por avaliação registrada, a aplicação
da recomendação somente dentro da política do projeto, a degradação determinística e o histórico
auditável, preservando a autoridade do Orchestrator
([ADR 0003](0003-autoridade.md)) e os contratos dos ADRs 0030, 0031 e 0034.

## Decisão humana explícita

A ativação vive em `projects.decision_activation` (`jsonb`), separada de `projects.policy`, e é
exposta por `POST`/`GET`/`DELETE /api/projects/:id/decision-activation` e pela CLI
`decision-activation activate|show|disable`. O pedido de ativação exige:

- `definitionId` e `definitionVersion` da definição versionada;
- `evaluationId` de uma avaliação persistida em `decision_evaluations`;
- `decidedBy` com a identidade do responsável humano pela decisão;
- `reason` opcional e `model` opcional (`{ id, version }`).

A ativação só é aceita quando a avaliação registrada existe e pertence à mesma definição,
à mesma versão/hash e ao mesmo modelo/versão que a definição persistida. Ativação sem avaliação,
avaliação de outra versão/definição/modelo, referência inválida ou pedido com segredo é recusada
com motivo e auditada em `decision-activation.refused`; a aceita registra o snapshot imutável de
definição/versão/hash, avaliação, modelo/versão, `decidedBy`, motivo e `activatedAt` e emite
`decision-activation.activated`. A desativação emite `decision-activation.disabled`; sem
ativação o projeto permanece apenas em Modo de observação, sem influenciar seleção.

## Recomendação dentro da política

Durante a criação do Run de um projeto com versão ativa — inclusive em Runs criados por
Trigger GitHub, Retry e Resposta humana, não só `POST /api/runs` —, o Orchestrator consulta o
adapter configurado com o mesmo contrato sanitizado e valida a saída contra a definição,
verificando que a definição/hash e o modelo/versão coincidem com o snapshot ativado. A
recomendação é então resolvida determinísticamente:

- a alternativa discreta mapeia para um tier/esforço permitido (`low`/`economy` →
  `economy/low`, `medium`/`standard` → `standard/medium`, `high`/`premium` →
  `premium/high`);
- a seleção proposta só é aplicada se `policy.allowedModels` permitir um modelo elegível para
  esse tier/esforço; alternativas não mapeadas, tiers fora da política e modelos não permitidos
  são recusados;
- um `modelTier` explícito do operador prevalece (`deterministic-precedence`);
- a recomendação não pode rebaixar a classificação determinística (tier ou esforço menor que o
  recomendado pelas regras determinísticas, por exemplo risco alto/irreversível): rebaixamentos
  degradam para determinístico com motivo `deterministic-precedence`; melhorias dentro da
  política (`allowedModels`) são permitidas;
- privacidade, permissões, qualidade, orçamento e autonomia não mudam: a recomendação altera
  apenas `modelTier`/esforço da classificação efetiva do Run, mantendo dimensões determinísticas,
  tarefa, requisitos, política, autorização de escrita, provas e Limpeza sob autoridade do
  Orchestrator. A recomendação continua advisory (`authorizesEffect: false`) e nunca autoriza
  efeito.

Falha, timeout (limite configurável por `FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS`),
indisponibilidade, resposta inválida, versão de adapter divergente da ativada ou recomendação
fora da política degradam para as regras determinísticas e registram o motivo (`timeout`,
`unavailable`, `api-error`, `invalid-response`, `outside-policy`, `activation-mismatch` ou
`deterministic-precedence`) sem interromper a criação nem a execução do Run.

## Histórico auditável

O histórico reutiliza `decision_observations` com `policy.mode = "active"`,
`observationOnly: false`, `influencesSelection: true`, `authorizesEffect: false` e o snapshot da
ativação (`evaluationId`, modelo, `decidedBy`, motivo e `activatedAt`), mantendo entrada
sanitizada, política, alternativas, recomendação (inclusive quando recusada por política),
escolha efetiva, resultado real e Limpeza. `effectiveChoice.source` passa a distinguir
`deterministic` de `decision-model`. Os eventos
`decision-observation.recorded|recommended|fallback|outcome` e
`decision-activation.applied|fallback` registram apenas referências, resumo, motivos e
marcadores advisory, sem justificativa, segredos ou raciocínio privado. O registro ativo usa o
mesmo histórico imutável de observação, atualizado apenas no fechamento idempotente de
resultado/Limpeza/concordância.

## Verificação

`bun run check` cobre o contrato de domínio (pedido/configuração, validação contra avaliação
registrada, mapeamento de alternativas, política de `allowedModels`, precedência determinística,
snapshot de política ativa e escolha efetiva), a API do Orchestrator (ativação aceita e recusada
auditada, aplicação dentro da política, fallback para timeout/indisponibilidade/resposta
inválida/fora da política, modo observação preservado sem ativação, desativação e ausência de
segredos/raciocínio privado) e a CLI/formatação. `bun run test:pilot` exercita em PostgreSQL real
a ativação condicionada à avaliação via CLI/API, recusas auditadas, mudança de seleção dentro da
política, recusa de contornar `allowedModels`/autonomia, fallback determinístico sob versão ativa,
histórico completo sem segredos e manutenção da autoridade de escrita e Limpeza.

## Limites

A seleção adaptativa de esforço/orçamento entre provedores e a central de decisões humanas em
linguagem natural continuam fora desta fatia.
