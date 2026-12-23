# Seleção determinística de Harness, provedor, modelo, esforço e alternativas

O ticket #77 exige que a seleção deixe de ser uma cadeia fixa por tier e passe a
ser uma decisão determinística e explicável no domínio compartilhado. O
Orchestrator continua sendo a autoridade e aplica a decisão no `permit`, sem
autorizar processo quando não há alternativa elegível. Este ADR registra o
contrato público de `@software-factory/core`, a persistência/auditoria no
Orchestrator e os limites desta fatia, sujeito aos ADRs 0003, 0005, 0015,
0019, 0032, 0035 e 0036.

## Contrato de domínio

`selectExecution` (`@software-factory/core`) recebe:

- a Task e a `policy` do projeto (`autonomy`, `allowedModels`, `maxAttempts` e
  os filtros abaixo);
- a classificação multidimensional do Ticket (e o tier explícito opcional);
- o catálogo do Harness (`availableModels`, strings `provider/model` ou
  entradas com `harness`, `provider`, `model`, esforços suportados,
  privacidade, permissões, qualidade, autonomia mínima, disponibilidade,
  conta, custo/prazo estimados);
- o resultado da seleção de Runners da spec 0.2 (`runnerSelection`), com
  escolhido e avaliações rejeitadas;
- as tentativas já realizadas (`attempted`), fatos opcionais de orçamento e
  cota, observações de custo e uma recomendação de Modelo de decisão ativo.

A decisão (`SelectionDecision`, `version: 1`) contém:

- `choice`: Runner, Harness, provedor, modelo, esforço, spec
  `provider/model#effort`, tier, estimativa de custo/prazo e motivos;
- `alternatives`: todas as alternativas elegíveis ordenadas (a escolhida é a
  primeira, com `selected: true` e `rank`);
- `rejected`: alternativas rejeitadas com `source` (`runner`, `policy`,
  `catalog`, `cost`, `quota`, `attempt`), dimensões quando existirem e
  `reasons`/`reason` legíveis;
- `modelDecision`: se houve recomendação ativa, se foi aplicada, esforço/tier
  recomendados, motivo de degradação (`outside-policy` ou
  `deterministic-precedence`) e motivos;
- `summary` e `reasons` (quando não há escolha), além de `evaluatedAt` quando o
  chamador fornece o relógio. Sem relógio externo a mesma entrada produz
  exatamente a mesma saída.

`formatSelectionDecisionLines` formata a decisão para API e CLI sem segredos.
`validateSelectionDecisionPolicy` recusa política inválida e a seleção falha
fechada quando a política é inválida ou `allowedModels` está vazio.

## Filtros de elegibilidade e determinismo

O catálogo é normalizado e ordenado antes de qualquer decisão. Só variantes
exatas de `allowedModels` (`provider/model#effort`) participam; entradas do
catálogo fora de `allowedModels`, provedores/harnesses/modelos proibidos,
variantes de esforço não permitidas, indisponibilidade, privacidade abaixo do
mínimo, permissões não autorizadas/negadas, qualidade abaixo do mínimo e
autonomia insuficiente para a Task ou para o candidato são rejeitadas com
motivo. O Runner só é escolhido quando `runnerSelection` aponta um elegível;
caso contrário não há combinação elegível e as avaliações rejeitadas do Runner
entram em `rejected`.

Fatos opcionais filtram o restante:

- **Orçamento**: `exhausted`, `remainingUsd` (estimativa de custo acima do
  restante é rejeitada) e `maxAttemptCostUsd` (política ou fato);
- **Cota**: entradas por provedor/modelo/conta/janela esgotadas, além de
  provedores/modelos esgotados;
- **Prazo**: `maxDurationMs` opcional compara o prazo estimado;
- **Tentativas**: variantes em `attempted` são rejeitadas como já tentadas e
  `maxAttempts` encerra alternativas quando atingido.

O custo/prazo por variante usa a média das últimas 5 observações de custo
correspondentes (`source: "observed"`), ou a estimativa do catálogo
(`source: "catalog"`), ou `unknown`. O esforço preferido vem da classificação
multidimensional (ou do tier explícito), desde que exista variante elegível na
política e no catálogo; a ordenação determinística usa distância de esforço,
custo estimado, posição na cadeia padrão do tier, ordem em `allowedModels`,
prazo, qualidade e desempate textual. Modelos/provedores proibidos nunca
participam da escolha.

O custo observado não cria um limiar implícito que rebaixe o esforço por conta
própria: a classificação multidimensional (ou o tier explícito e a
recomendação ativa dentro da política) domina a escolha de esforço, e o custo
observado entra como estimativa da variante, desempate na ordenação e
restrição quando excede o orçamento restante ou `maxAttemptCostUsd`. Quando o
orçamento ou o teto de custo exclui o esforço preferido, a seleção escolhe o
próximo esforço elegível; essa regra determinística é coberta pelos testes de
seleção e mantém o custo observado atuando em estimativa, orçamento e
ordenação sem sobrepor a classificação.

## Modelos de decisão ativos

Sem Modelo de decisão ativo, regras determinísticas bastam. Quando há uma
recomendação ativa, ela só é aplicada se o esforço recomendado existir entre
as variantes elegíveis pela política e pelo catálogo; fora da política ou do
catálogo a seleção degrada para o determinístico e registra `outside-policy`.
Um `modelTier` explícito do operador prevalece (`deterministic-precedence`). A
recomendação nunca contorna `allowedModels`, provedores/modelos proibidos,
privacidade, permissões, qualidade, autonomia, orçamento ou cota.

## Permit, persistência e auditoria

No `POST /api/runs/:id/permit` (segunda fase), o Orchestrator monta o resumo do
Runner persistido em `runs.selection`, aplica `selectExecution` ao catálogo
informado pelo Runner e às tentativas `attempted`, e:

- com escolha, reserva a tentativa atomicamente (`reserveAttempt`) com a spec
  escolhida e devolve `candidate` compatível com o protocolo de um Runner,
  acrescentando `selection`;
- sem escolha, não reserva tentativa nem inicia processo, persiste a decisão
  rejeitada e devolve `null` (compatível com o Runner atual);
- persiste a decisão em `runs.selection.decision` via
  `updateRunSelection` (condicionado a holder/fencing/token e autoridades de
  recurso/capacidade) e grava `selection.decided` com escolha, alternativas,
  rejeições, motivos e resumo do modelo de decisão, sem prompt/segredos.

`GET /api/runs/:id` expõe `selectionDecision` (e `run.selection.decision`),
`GET /api/runs` e `/api/status` expõem a decisão dentro de `selection`.
`GET /api/runs/:id/selection` devolve a decisão persistida e a explicação
formatada. A CLI imprime a seleção em `run show` e oferece
`run selection RUN_ID [--json]`. `POST /api/projects` valida os novos campos de
política (`forbiddenProviders`, `forbiddenModels`, `allowedHarnesses`,
`forbiddenHarnesses`, `privacy`, `allowedPermissions`, `deniedPermissions`,
`minQuality`, `allowedEfforts`, `maxAttemptCostUsd`) e `project add` expõe os
flags correspondentes.

## Verificação e limites

`bun run check` cobre escolha/alternativas/rejeições determinísticas, filtros
de política/privacidade/permissões/qualidade/autonomia/disponibilidade/Runner/
orçamento/cota, esforço por classificação e custo observado, modelo/provedor
proibido, precedência determinística, recomendação ativa dentro/fora da
política, política inválida, persistência/explicação via API e CLI. O piloto
(`bun run test:pilot`) cobre o caminho real com um Runner, seleção de esforço,
modelo proibido, ausência de alternativa elegível sem processo e explicação em
API/CLI.

A persistência transacional de orçamento e cotas (#78/#79), a execução do
Fallback trocando apenas dimensões permitidas (#81/#83) e a conciliação de
custo real (#82) pertencem aos tickets seguintes; esta fatia fornece o
contrato de decisão e os fatos opcionais que eles consomem.
