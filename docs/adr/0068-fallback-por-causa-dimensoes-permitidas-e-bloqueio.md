# Fallback por causa trocando apenas dimensões permitidas e bloqueio sem alternativa

O ticket #81 exige que o Orchestrator decida cada nova tentativa pela causa
classificada, usando as alternativas elegíveis da seleção e mudando apenas a
dimensão necessária, sem contornar política, qualidade, permissões, privacidade
ou orçamento. Sem alternativa elegível, o Run termina `blocked` com impedimento
registrado e sem novo runtime/processo. Este ADR registra o contrato de domínio,
o fluxo de `permit`/Runner, a auditoria e os limites desta fatia, sujeito aos
ADRs 0003, 0005, 0036, 0038, 0040 e 0041.

## Contrato de domínio

`selectExecution` (`@software-factory/core`) aceita opcionalmente
`fallback: { cause, previous }`, onde `cause` é uma das nove causas fechadas de
`FALLBACK_TAXONOMY` e `previous` descreve as dimensões da tentativa anterior
(`runnerId`, `harness`, `provider`, `model`, `effort`, `spec`, `account`).

Quando `fallback` está presente:

- a definição da causa decide `allowedDimensions`; todas as dimensões fora dela
  ficam travadas nos valores da tentativa anterior e uma troca indevida é
  rejeitada com fonte `fallback` e motivo legível;
- ao menos uma dimensão permitida precisa mudar (quando a tentativa anterior
  informa valores comparáveis);
- `quota-exhausted` nunca repete o provedor anterior, mesmo trocando o modelo;
- `invalid-authorization` (`fallbackAllowed: false`) rejeita todas as
  alternativas e encerra sem Fallback com motivo
  `invalid-authorization does not allow fallback`;
- para `runner-saturation`, a mesma spec pode ser novamente elegível apenas em
  outro Runner, porque a dimensão trocada é `runner`;
- todos os filtros normais continuam valendo antes de qualquer escolha:
  `allowedModels` e variantes exatas, provedores/modelos proibidos, Harness,
  esforço, autonomia, privacidade, permissões, qualidade, disponibilidade,
  prazo, orçamento, cota, tentativas já realizadas e `maxAttempts`. Nenhum
  Fallback contorna as restrições `policy`, `quality`, `permissions`,
  `privacy` e `budget`.

A decisão continua determinística e passa a carregar `fallback`:
`taxonomyVersion`, `cause`, `fallbackAllowed`, `allowedDimensions`,
`restrictions`, `previous`, `changedDimensions`, `outcome`
(`selected`/`blocked`) e `blockedReason`. `formatSelectionDecisionLines` mostra
causa, dimensões permitidas/alteradas, restrições, resultado, alternativas,
escolha efetiva e rejeições.

## Fluxo no Orchestrator e no Runner

O `POST /api/runs/:id/permit` deriva a causa do último evento `model.failed`
normalizado correspondente à última spec em `attempted` (reclassificando pelas
evidências fechadas, nunca aceitando causa afirmada sem evidência nem texto
livre do cliente) e reconstrói a tentativa anterior a partir de
`runs.selection.decision.choice` ou, na ausência dele, da última spec tentada.
Contexto de Fallback inválido falha fechado; uma causa com dimensões mutáveis
exige valores comparáveis da tentativa anterior e ao menos uma dimensão
permitida efetivamente alterada. Falhas de verificação/delivery e fatos de
ambiente/capacidade do Runner entram na mesma classificação determinística.
A decisão é persistida em `runs.selection.decision` e emitida em
`selection.decided` com o resumo `fallback` (causa, dimensões, escolha e
resultado). Quando não há escolha:

1. orçamento e cota esgotados mantêm precedência e seus bloqueios existentes;
2. com causa de Fallback, o Run é bloqueado via `updateRunStatus` (`blocked`),
   com `result.reason: "fallback-blocked"` (ou `invalid-authorization` para
   autorização inválida) e `result.fallback` contendo causa, versão, dimensões,
   restrições, tentativa anterior, `blockedReason`, motivos, alternativas e
   rejeições;
3. o Orchestrator grava `fallback.blocked` sem segredos, empacota o contexto
   terminal e publica o comentário de bloqueio quando aplicável;
4. nenhuma tentativa é reservada, nenhum `model.attempt` é criado e o Runner
   não inicia novo processo do Harness; a resposta humana posterior continua
   criando novo Trigger/Run.

O Runner mantém a classificação determinística de causa e pede novo `permit`
para toda causa com `fallbackAllowed: true`; `invalid-authorization` encerra sem
pedir novo permit. Respostas `blocked` são refletidas no manifesto sem spawn de
novo processo. Sem escolha já na primeira seleção, o Runner também encerra o Run
`blocked` com impedimento registrado.

## Auditoria, API e CLI

- `GET /api/runs/:id` expõe `selectionDecision` com `fallback`, `failure` e
  `fallback`;
- `GET /api/runs/:id/selection` expõe a decisão e a explicação formatada;
- `GET /api/events?type=selection.decided` e
  `GET /api/events?type=fallback.blocked` auditam causa, alternativas, escolha
  efetiva e resultado;
- `bun run sf -- run selection RUN_ID [--json]`, `run show RUN_ID` e `runs`
  mostram a causa, dimensões permitidas/alteradas, restrições, alternativas,
  escolha e resultado; eventos, decisões e resultados não contêm prompt,
  raciocínio privado nem segredos.

## Verificação e limites

`bun run check` cobre as nove causas no domínio (dimensões permitidas,
`quota-exhausted` sem repetir provedor, `invalid-authorization` sem Fallback,
bloqueio sem alternativa, proibidos nunca escolhidos, restrições invioláveis,
formatação) e testes HTTP do `permit` com causa auditada, escolha alternativa,
bloqueio sem nova tentativa e eventos sem segredos. O piloto cobre todas as
causas via API/CLI com decisão ou bloqueio limpo, modelo proibido nunca
escolhido, e um Runner real que falha por `model-unavailable`, troca apenas o
modelo no mesmo provedor e bloqueia sem um terceiro processo do Harness.

Para `runner-saturation` a seleção no domínio só aceita candidato com outro
Runner; o `permit` atual não executa transferência de um Run ativo para outro
Runner, então um Run sem outro Runner selecionável termina bloqueado com causa
`runner-saturation`.
