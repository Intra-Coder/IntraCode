# CLI

A CLI envia requisições à API em loopback do Orchestrator e compartilha a camada de Operação estruturada. Cada entrada documenta a sintaxe completa do comando, seus flags e se a operação é somente leitura ou persistente. Invoque os comandos com `bun run sf --` antes do comando.

## <a id="budget-set"></a>budget set

```text
bun run sf -- budget set --scope run|project|mission|maintenance --id ID --limit-usd N [--json]
```

Define ou atualiza um Orçamento em USD para o escopo informado. Efeito persistente verificado antes de cada tentativa.

**Learn:** [Orçamento](../learn/cost-and-metrics.md#orcamento)

## <a id="budget-show"></a>budget show

```text
bun run sf -- budget show SCOPE ID [--json]
```

Consulta um Orçamento específico com consumo e reservas. Somente leitura.

**Learn:** [Orçamento](../learn/cost-and-metrics.md#orcamento)

## <a id="budgets"></a>budgets

```text
bun run sf -- budgets [--scope S] [--id ID] [--run RUN_ID] [--project ID] [--mission MISSION_ID] [--json]
```

Lista Orçamentos filtráveis por escopo, identificador, Run, projeto ou Missão. Somente leitura.

**Learn:** [Orçamento](../learn/cost-and-metrics.md#orcamento)

## <a id="capacity-reservations"></a>capacity-reservations

```text
bun run sf -- capacity-reservations [--state pending|active|expired|released|all] [--run RUN_ID] [--runner RUNNER_ID] [--json]
```

Lista Reservas de capacidade por estado, Run e Runner, com Fencing token e TTL. Somente leitura.

**Learn:** [Reserva de capacidade](../learn/capacity.md#reserva-de-capacidade)

## <a id="ci-close"></a>ci close

```text
bun run sf -- ci close EXPERIMENT_ID --project ID --commit SHA --confirm [--ref BRANCH | --samples-file PATH] [--author NAME] [--json]
```

Compara com a medição inicial e grava o veredito. Mudança recusada cria um Run Implement que desfaz o commit informado.

**Learn:** [Experimento de CI](../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="ci-list"></a>ci list

```text
bun run sf -- ci list [--project ID] [--json]
```

Lista os experimentos, do mais novo ao mais antigo, com o veredito e os motivos. Somente leitura.

**Learn:** [Experimento de CI](../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="ci-measure"></a>ci measure

```text
bun run sf -- ci measure --command TEXT [--runs N]
```

Executa o comando N vezes nesta máquina (5 por padrão) e imprime as medições em JSON. Não fala com o Orchestrator.

**Learn:** [Experimento de CI](../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="ci-open"></a>ci open

```text
bun run sf -- ci open --project ID --pipeline NAME --metric wallSeconds|runnerSeconds|queueSeconds|setupSeconds --hypothesis TEXT [--ref BRANCH | --samples-file PATH] [--author NAME] [--json]
```

Guarda a medição atual e a hipótese. Sem `--samples-file`, lê as últimas 20 execuções do workflow `--pipeline` no GitHub Actions.

**Learn:** [Experimento de CI](../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="ci-report"></a>ci report

```text
bun run sf -- ci report --project ID --pipeline FILE.yml [--ref BRANCH] [--json]
```

Mostra tempos medianos, falhas, instabilidade, cancelamentos, cache e os checks mais lentos de um workflow do GitHub Actions. Somente leitura.

**Learn:** [Experimento de CI](../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="command"></a>command

```text
bun run sf -- command "TEXTO" --project ID [--author NAME] [--branch BRANCH] [--confirmed-by NAME | --confirm] [--recommendation JSON] [--json]
```

Interpreta um Comando em linguagem natural como Operação estruturada proposta, aplica política, autonomia e confirmação e registra auditoria; pode executar a operação aceita. Efeito persistente.

**Learn:** [Comando em linguagem natural](../learn/delivery.md#comando-em-linguagem-natural)

## <a id="cost-metrics"></a>cost-metrics

```text
bun run sf -- cost-metrics [--project ID] [--mission ID] [--run ID] [--definition-version N] [--json]
```

Consulta a métrica Custo por Entrega aceita por projeto, Missão ou Run, incluindo a versão da definição. Somente leitura.

**Learn:** [Custo por Entrega aceita](../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="costs"></a>costs

```text
bun run sf -- costs [--by project|mission|task|model|runner|day] [--project ID] [--mission ID] [--task TASK] [--runner RUNNER_ID] [--model MODEL#EFFORT] [--from DATE] [--to DATE] [--json]
```

Mostra a despesa, o custo por Entrega aceita e a origem dos valores. Somente leitura.

**Learn:** [Origem do custo](../learn/cost-and-metrics.md#origem-do-custo)

## <a id="decision-activation-activate"></a>decision-activation activate

```text
bun run sf -- decision-activation activate --project ID --definition ID --version N --evaluation ID --decided-by ACTOR [--model ID@VERSION] [--reason TEXT] [--json]
```

Ativa explicitamente uma versão de Modelo de decisão vinculada a uma Avaliação registrada, com decisor obrigatório e modelo e motivo opcionais; registra auditoria. Efeito persistente.

**Learn:** [Ativação de Modelo de decisão](../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="decision-activation-disable"></a>decision-activation disable

```text
bun run sf -- decision-activation disable --project ID [--json]
```

Desativa a Ativação de Modelo de decisão do projeto. Efeito persistente.

**Learn:** [Ativação de Modelo de decisão](../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="decision-activation-show"></a>decision-activation show

```text
bun run sf -- decision-activation show --project ID [--json]
```

Consulta a configuração de Ativação de Modelo de decisão do projeto. Somente leitura.

**Learn:** [Ativação de Modelo de decisão](../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="decision-approve"></a>decision approve

```text
bun run sf -- decision approve DECISION_ID --reason TEXT [--author NAME] [--recommendation JSON] [--json]
```

Aprova uma decisão pendente da Central de decisões com motivo, autor e recomendação opcional; registra a Operação estruturada. Efeito persistente.

**Learn:** [Central de decisões](../learn/delivery.md#central-de-decisoes)

## <a id="decision-definition-register"></a>decision-definition register

```text
bun run sf -- decision-definition register --file PATH [--version N] [--json]
```

Registra uma nova versão de Definição de Modelo de decisão a partir de arquivo JSON, com hash imutável. Efeito persistente.

**Learn:** [Definição de Modelo de decisão](../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="decision-definition-show"></a>decision-definition show

```text
bun run sf -- decision-definition show ID [--version N] [--json]
```

Consulta uma Definição de Modelo de decisão por identificador e versão opcional. Somente leitura.

**Learn:** [Definição de Modelo de decisão](../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="decision-definitions"></a>decision-definitions

```text
bun run sf -- decision-definitions [--id ID] [--latest] [--json]
```

Lista Definições de Modelo de decisão versionadas, com filtro por identificador e opção de última versão. Somente leitura.

**Learn:** [Definição de Modelo de decisão](../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="decision-evaluation-compare"></a>decision-evaluation compare

```text
bun run sf -- decision-evaluation compare --set ID [--set-version N] [--json]
```

Compara Avaliações históricas registradas de um Conjunto de casos históricos. Somente leitura.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="decision-evaluation-run"></a>decision-evaluation run

```text
bun run sf -- decision-evaluation run --set ID [--set-version N] --definition ID [--definition-version N] [--model ID@VERSION] [--json]
```

Executa uma Avaliação histórica sobre um Conjunto de casos históricos com Definição de Modelo de decisão e modelo opcional, persistindo o resultado imutável. Efeito persistente.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="decision-evaluation-show"></a>decision-evaluation show

```text
bun run sf -- decision-evaluation show EVALUATION_ID [--json]
```

Consulta uma Avaliação histórica registrada com recomendações, falhas, concordância, custo e latência. Somente leitura.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="decision-evaluations"></a>decision-evaluations

```text
bun run sf -- decision-evaluations [--set ID] [--set-version N] [--definition ID] [--definition-version N] [--model-id ID] [--model-version VERSION] [--json]
```

Lista Avaliações históricas registradas com filtros de conjunto, definição, modelo e versões. Somente leitura.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="decision-observation-configure"></a>decision-observation configure

```text
bun run sf -- decision-observation configure --project ID --definition ID --version N [--json]
```

Configura o Modo de observação de um projeto para uma versão de Definição de Modelo de decisão. Efeito persistente.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="decision-observation-disable"></a>decision-observation disable

```text
bun run sf -- decision-observation disable --project ID [--json]
```

Desativa o Modo de observação do projeto. Efeito persistente.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="decision-observation-metrics"></a>decision-observation metrics

```text
bun run sf -- decision-observation metrics [--project ID] [--definition ID] [--model ID] [--json]
```

Consulta métricas agregadas do Modo de observação por projeto, definição e modelo. Somente leitura.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="decision-observation-show"></a>decision-observation show

```text
bun run sf -- decision-observation show --project ID [--json]
```

Consulta a configuração do Modo de observação do projeto. Somente leitura.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="decision-observations"></a>decision-observations

```text
bun run sf -- decision-observations [--project ID] [--run ID] [--definition ID] [--model ID] [--status pending|recommended|fallback] [--json]
```

Lista observações do Modo de observação com filtros de projeto, Run, definição, modelo e status. Somente leitura.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="decision-reject"></a>decision reject

```text
bun run sf -- decision reject DECISION_ID --reason TEXT [--author NAME] [--recommendation JSON] [--json]
```

Rejeita uma decisão pendente da Central de decisões com motivo, autor e recomendação opcional; registra a Operação estruturada. Efeito persistente.

**Learn:** [Central de decisões](../learn/delivery.md#central-de-decisoes)

## <a id="decisions"></a>decisions

```text
bun run sf -- decisions [--project ID] [--json]
```

Consulta a Central de decisões com Runs bloqueados, decisões pendentes, revisões, filas, estados de aceite e Propostas Retro. Somente leitura.

**Learn:** [Central de decisões](../learn/delivery.md#central-de-decisoes)

## <a id="decomposition-publish"></a>decomposition publish

```text
bun run sf -- decomposition publish RUN_ID
```

Publica a Decomposição no GitHub conforme o modo do projeto e registra vínculo e publicação. Efeito persistente.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="decomposition-show"></a>decomposition show

```text
bun run sf -- decomposition show RUN_ID [--json]
```

Consulta a Decomposição de um Run com artefato verificado, publicação e recortes. Somente leitura.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="env-list"></a>env list

```text
bun run sf -- env list --project ID [--json]
```

Mostra as Variáveis do projeto, sem o valor das secretas, e os nomes do `.env.example` da branch base que ainda faltam. Somente leitura.

**Learn:** [Variável do projeto](../learn/vault.md#variavel-do-projeto)

## <a id="env-remove"></a>env remove

```text
bun run sf -- env remove NAME --project ID --reason TEXT [--confirm] [--author NAME] [--json]
```

Remove uma variável legível ou apaga a secreta do Cofre. Apagar do Cofre exige `--confirm`. Efeito persistente.

**Learn:** [Variável do projeto](../learn/vault.md#variavel-do-projeto)

## <a id="env-set"></a>env set

```text
bun run sf -- env set NAME --project ID (--value TEXT | --file PATH | --secret [--file PATH]) [--reason TEXT] [--author NAME] [--json]
```

Grava uma variável legível, ou com `--secret` uma secreta no Cofre, lida do terminal, da entrada padrão ou de `--file`. A legível exige `--reason`. Efeito persistente.

**Learn:** [Variável do projeto](../learn/vault.md#variavel-do-projeto)

## <a id="estimates"></a>estimates

```text
bun run sf -- estimates --project ID [--task TASK] [--spec SPEC] [--json]
```

Consulta estimativas de consumo e custo por projeto, Task ou spec com histórico observado. Somente leitura.

**Learn:** [Estimativas e recalibração](../learn/capacity.md#estimativas-e-recalibracao)

## <a id="fallback-taxonomy"></a>fallback taxonomy

```text
bun run sf -- fallback taxonomy [--json]
```

Consulta a Taxonomia de Fallback pública e versionada, com causas, dimensões permitidas e restrições. Somente leitura.

**Learn:** [Taxonomia de Fallback](../learn/decisions.md#taxonomia-de-fallback)

## <a id="github-poll"></a>github poll

```text
bun run sf -- github poll [--project ID] [--json]
```

Executa sob demanda o polling dos Triggers do GitHub configurados, podendo aceitar eventos e criar Triggers e Runs. Efeito persistente.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="historical-case-set-create"></a>historical-case-set create

```text
bun run sf -- historical-case-set create --file PATH [--version N] [--json] (alias: case-set)
```

Cria um Conjunto de casos históricos versionado e imutável a partir de arquivo JSON. Efeito persistente. Aceita o alias case-set.

**Learn:** [Conjunto de casos históricos](../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="historical-case-set-show"></a>historical-case-set show

```text
bun run sf -- historical-case-set show ID [--version N] [--json]
```

Consulta um Conjunto de casos históricos por identificador e versão opcional. Somente leitura.

**Learn:** [Conjunto de casos históricos](../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="historical-case-sets"></a>historical-case-sets

```text
bun run sf -- historical-case-sets [--id ID] [--latest] [--json] (alias: case-sets)
```

Lista Conjuntos de casos históricos versionados, com filtro por identificador e opção de última versão. Somente leitura. Aceita o alias case-sets.

**Learn:** [Conjunto de casos históricos](../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="implementations-pause"></a>implementations pause

```text
bun run sf -- implementations pause --project ID --reason TEXT [--confirmed-by NAME | --confirm] [--author NAME] [--branch BRANCH] [--json]
```

Pausa explicitamente Implement e Tasks de escrita equivalentes por Operação estruturada confirmada, registrando motivo e Regime de fila. Efeito persistente.

**Learn:** [Pausa e retomada](../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="implementations-resume"></a>implementations resume

```text
bun run sf -- implementations resume --project ID --reason TEXT [--confirmed-by NAME | --confirm] [--author NAME] [--branch BRANCH] [--json]
```

Retoma explicitamente Implement e Tasks de escrita equivalentes por Operação estruturada confirmada, registrando motivo e Regime de fila. Efeito persistente.

**Learn:** [Pausa e retomada](../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="maintenance"></a>maintenance

```text
bun run sf -- maintenance [--project ID] [--json]
```

Consulta limites de manutenção, Runs bloqueados e visão Ratchet, opcionalmente por projeto. Somente leitura.

**Learn:** [Orçamento e capacidade de manutenção](../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="maintenance-set"></a>maintenance set

```text
bun run sf -- maintenance set --project ID [--budget-usd N] [--max-concurrent N] [--json]
```

Configura Orçamento e/ou capacidade dedicados à manutenção de um projeto. Efeito persistente no Orchestrator.

**Learn:** [Orçamento e capacidade de manutenção](../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="maintenance-show"></a>maintenance show

```text
bun run sf -- maintenance show PROJECT_ID [--json]
```

Consulta os limites dedicados de manutenção de um projeto, Runs bloqueados e visão Ratchet. Somente leitura.

**Learn:** [Orçamento e capacidade de manutenção](../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="metrics"></a>metrics

```text
bun run sf -- metrics [--definition delivery-flow|reliability] [--project ID] [--mission ID] [--run ID] [--definition-version N] [--json] (aliases: flow-metrics, delivery-metrics, reliability-metrics)
```

Consulta as métricas versionadas de entrega e confiabilidade por projeto, Missão ou Run, com filtro de definição e versão. Somente leitura. Aceita os aliases flow-metrics, delivery-metrics e reliability-metrics.

**Learn:** [Métricas de entrega e confiabilidade](../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="mission-create"></a>mission create

```text
bun run sf -- mission create [--id ID] --name NAME --project PROJECT [--scope JSON] [--json]
```

Cria uma Missão com identificador opcional, nome, projeto e escopo JSON. Efeito persistente no Orchestrator.

**Learn:** [Missão](../learn/cost-and-metrics.md#missao)

## <a id="mission-runs"></a>mission runs

```text
bun run sf -- mission runs MISSION_ID [--json]
```

Lista os Runs vinculados a uma Missão. Somente leitura.

**Learn:** [Missão](../learn/cost-and-metrics.md#missao)

## <a id="mission-show"></a>mission show

```text
bun run sf -- mission show MISSION_ID [--json]
```

Consulta uma Missão com identidade, escopo, Runs vinculados e uso agregado. Somente leitura.

**Learn:** [Missão](../learn/cost-and-metrics.md#missao)

## <a id="missions"></a>missions

```text
bun run sf -- missions [--project ID] [--json]
```

Lista Missões, opcionalmente filtradas por projeto. Somente leitura.

**Learn:** [Missão](../learn/cost-and-metrics.md#missao)

## <a id="offers"></a>offers

```text
bun run sf -- offers [--state offered|confirmed|expired|released|all] [--run RUN_ID] [--runner RUNNER_ID] [--json]
```

Lista Ofertas de Runner por estado, Run e Runner, com lease e Fencing token. Somente leitura.

**Learn:** [Oferta](../learn/capacity.md#oferta)

## <a id="operation-cancel"></a>operation cancel

```text
bun run sf -- operation cancel OPERATION_ID --reason TEXT [--confirm] [--author NAME] [--recommendation JSON] [--json]
```

Cancela uma operação pendente com motivo e confirmação opcional; registra a Operação estruturada e auditoria. Efeito persistente.

**Learn:** [Operação estruturada](../learn/delivery.md#operacao-estruturada)

## <a id="operations"></a>operations

```text
bun run sf -- operations [--project ID] [--kind KIND] [--limit N] [--json]
```

Consulta a trilha de Operações estruturadas com filtros de projeto, tipo e limite, sem segredos nem raciocínio privado. Somente leitura.

**Learn:** [Operação estruturada](../learn/delivery.md#operacao-estruturada)

## <a id="price-import"></a>price import

```text
bun run sf -- price import [--provider ID] [--from DATE] [--author NAME] [--json]
```

Lê da entrada padrão a saída de `opencode models --verbose` e inclui os preços que mudaram. Efeito persistente.

**Learn:** [Origem do custo](../learn/cost-and-metrics.md#origem-do-custo)

## <a id="price-set"></a>price set

```text
bun run sf -- price set --provider ID (--model ID --input USD --output USD [--cached-input USD] [--cache-write USD] | --monthly USD) --source TEXT [--from DATE] [--author NAME] [--json]
```

Inclui o preço de um modelo, em US$ por milhão de tokens, ou a mensalidade de uma assinatura. Preços antigos não são alterados. Efeito persistente.

**Learn:** [Origem do custo](../learn/cost-and-metrics.md#origem-do-custo)

## <a id="prices"></a>prices

```text
bun run sf -- prices [--json]
```

Lista o catálogo de preços. Somente leitura.

**Learn:** [Origem do custo](../learn/cost-and-metrics.md#origem-do-custo)

## <a id="project-add"></a>project add

```text
bun run sf -- project add --id exemplo --name Exemplo --repo-path PATH --remote URL --allowed-models SPEC[,SPEC] [--base-branch dev] [--autonomy 2] [--autonomy-by-branch BRANCH=LEVEL,...] [--autonomy-by-change-nature NATURE=LEVEL,...] [--allowed-branches B1,B2] [--allowed-environments staging,production] [--allowed-change-natures read,write] [--max-attempts 2] [--forbidden-providers P1,P2] [--forbidden-models M1,M2] [--allowed-harnesses H1,H2] [--forbidden-harnesses H1,H2] [--privacy standard|restricted|local-only] [--min-quality low|medium|high] [--allowed-permissions P1,P2] [--denied-permissions P1,P2] [--allowed-efforts E1,E2] [--max-attempt-cost-usd N] [--resource-ttl-ms N] [--host-resource-ttl-ms N] [--project-resource-ttl-ms N] [--global-resource-ttl-ms N] [--capacity-reservation-ttl-ms N] [--max-concurrent-runs N] [--max-rework-attempts N] [--artifact-ttl-seconds N] [--recovery-copy-ttl-seconds N] [--run-result-ttl-seconds N] [--recovery-area-ttl-seconds N] [--allowed-runner-kinds K1,K2] [--allowed-runner-profiles P1,P2] [--preferred-runner-profiles P1,P2] [--reassign-orphan-runs] [--max-reassignments N] [--review-queue-threshold N] [--implementation-pause-mode auto|paused|active] [--self-maintenance] [--self-maintenance-repo OWNER/REPO,...] [--allow-force-push] [--skills ID[:TASK+TASK],...] [--github-repo OWNER/REPO] [--github-labels LABEL=TASK,...] [--github-commands COMMAND=TASK,...] [--github-authors LOGIN,...] [--github-decomposition none|comment|sub-issues]
```

Cadastra o projeto consumidor e grava sua política, autonomia, limites, modelos e configuração GitHub; repetir o cadastro substitui a política. Os flags `--*-ttl-seconds` definem a Política de retenção e não aceitam valor negativo. Efeito persistente no Orchestrator.

**Learn:** [Autonomia](../learn/delivery.md#autonomia)

## <a id="projects"></a>projects

```text
bun run sf -- projects
```

Lista os projetos consumidores cadastrados e imprime o resultado em JSON. Somente leitura.

**Learn:** [IntraCode](../learn/overview.md#factory)

## <a id="queues"></a>queues

```text
bun run sf -- queues [--project ID] [--json]
```

Consulta as filas persistidas por projeto, Task e estado e o Regime de fila, incluindo pausa de Implement e motivo. Somente leitura.

**Learn:** [Regime de fila](../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="quota-set"></a>quota set

```text
bun run sf -- quota set --provider P [--account A] [--model M] --window hour|day|week|month --limit-units N [--json]
```

Define ou atualiza uma Cota por provedor, conta, modelo, janela e limite de unidades. Efeito persistente.

**Learn:** [Cota](../learn/cost-and-metrics.md#cota)

## <a id="quota-show"></a>quota show

```text
bun run sf -- quota show PROVIDER ACCOUNT MODEL WINDOW [--json]
```

Consulta uma Cota específica com consumo e reservas. Somente leitura.

**Learn:** [Cota](../learn/cost-and-metrics.md#cota)

## <a id="quotas"></a>quotas

```text
bun run sf -- quotas [--provider P] [--account A] [--model M] [--window W] [--json]
```

Lista Cotas com filtros de provedor, conta, modelo e janela. Somente leitura.

**Learn:** [Cota](../learn/cost-and-metrics.md#cota)

## <a id="ratchet"></a>ratchet

```text
bun run sf -- ratchet [--project ID] [--json]
```

Consulta configurações, itens de dívida e seleções Ratchet, opcionalmente por projeto. Somente leitura.

**Learn:** [Task Ratchet](../learn/queues-and-maintenance.md#task-ratchet)

## <a id="ratchet-configure"></a>ratchet configure

```text
bun run sf -- ratchet configure --project ID [--enable|--disable] [--interval-seconds N] [--max-files N] [--max-changed-lines N] [--json]
```

Configura relógio e limites da Task Ratchet para um projeto, ligando-a ou desligando-a. Efeito persistente.

**Learn:** [Task Ratchet](../learn/queues-and-maintenance.md#task-ratchet)

## <a id="ratchet-debt-add"></a>ratchet debt add

```text
bun run sf -- ratchet debt add --project ID --key K --title T --description D --area A --evidence E1[,E2] [--paths P1[,P2]] [--priority N] [--max-files N] [--max-changed-lines N] [--json]
```

Adiciona um Item de dívida delimitado ao catálogo Ratchet do projeto, com escopo, evidência e limites. Efeito persistente.

**Learn:** [Item de dívida delimitado](../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="ratchet-debt-items"></a>ratchet debt-items

```text
bun run sf -- ratchet debt-items [--project ID] [--status open|selected|completed|deferred] [--json]
```

Lista itens de dívida delimitados do Ratchet com filtro de projeto e estado. Somente leitura.

**Learn:** [Item de dívida delimitado](../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="ratchet-tick"></a>ratchet tick

```text
bun run sf -- ratchet tick [--project ID] [--now ISO] [--json]
```

Executa o tick do relógio Ratchet para um ou todos os projetos configurados. Efeito persistente; pode selecionar itens e iniciar Runs Ratchet.

**Learn:** [Task Ratchet](../learn/queues-and-maintenance.md#task-ratchet)

## <a id="ratchet-trigger"></a>ratchet trigger

```text
bun run sf -- ratchet trigger --project ID [--source policy|clock] [--now ISO] [--json]
```

Dispara a avaliação Ratchet de um projeto por política ou relógio, podendo selecionar item e iniciar Run Ratchet. Efeito persistente.

**Learn:** [Task Ratchet](../learn/queues-and-maintenance.md#task-ratchet)

## <a id="reconciliation"></a>reconciliation

```text
bun run sf -- reconciliation [--json]
```

Consulta o estado da reconciliação distribuída: último ciclo, Runners, Runs ativos e órfãos, manifestos e pendências. Somente leitura.

**Learn:** [Recuperação](../learn/context-and-recovery.md#recuperacao)

## <a id="reference-add"></a>reference add

```text
bun run sf -- reference add --project ID --scenario TEXT --source ORIGIN [--source-kind prototype|design-system] --device NAME --viewport WxH [--pixel-ratio N] --file PATH [--checksum SHA256] [--width N] [--height N] [--format MIME] [--json]
```

Valida a imagem em `--file` e registra uma Referência aprovada para o projeto, cenário e dispositivo. O padrão de `--source-kind` é `prototype`. Os flags `--checksum`, `--width`, `--height` e `--format` declaram valores que o Orchestrator confere contra os bytes. Efeito persistente.

**Learn:** [Referência aprovada](../learn/visual-evidence.md#referencia-aprovada)

## <a id="reference-original"></a>reference original

```text
bun run sf -- reference original REFERENCE_ID --project ID --output PATH [--json]
```

Grava em `--output` os bytes originais de uma Referência aprovada e imprime tamanho e checksum. Sobrescreve o arquivo de destino. Somente leitura no Orchestrator.

**Learn:** [Referência aprovada](../learn/visual-evidence.md#referencia-aprovada)

## <a id="reference-show"></a>reference show

```text
bun run sf -- reference show REFERENCE_ID --project ID [--json]
```

Consulta uma versão de Referência aprovada. Somente leitura.

**Learn:** [Referência aprovada](../learn/visual-evidence.md#referencia-aprovada)

## <a id="references"></a>references

```text
bun run sf -- references --project ID [--scenario TEXT] [--device NAME] [--viewport WxH] [--json]
```

Lista as Referências aprovadas do projeto, com filtros de cenário, dispositivo e viewport. Somente leitura. Aceita o alias `reference list`.

**Learn:** [Referência aprovada](../learn/visual-evidence.md#referencia-aprovada)

## <a id="reservations"></a>reservations

```text
bun run sf -- reservations [--state active|expired|released|all] [--run RUN_ID] [--json] (alias: resources)
```

Lista Reservas de recurso compartilhado por estado e Run. Somente leitura. Aceita o alias resources.

**Learn:** [Reserva de recurso compartilhado](../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="retention"></a>retention

```text
bun run sf -- retention [--project ID] [--json]
```

Consulta a Política de retenção, os itens retidos, protegidos, expiráveis e adiados e as limpezas feitas. Somente leitura.

**Learn:** [Retenção](../learn/retention.md#retencao)

## <a id="retention-cleanup"></a>retention cleanup

```text
bun run sf -- retention cleanup [--project ID] [--json]
```

Executa o ciclo de limpeza por retenção para todos os projetos ou para `--project`. Só remove itens expirados com as provas exigidas. Efeito persistente e irreversível.

**Learn:** [Retenção](../learn/retention.md#retencao)

## <a id="retro-accept"></a>retro accept

```text
bun run sf -- retro accept PROPOSAL_ID --reason TEXT [--author NAME] [--recommendation JSON] [--json]
```

Registra a Decisão de proposta Retro de aceite, que materializa Trigger e Run vinculados à proposta. Efeito estruturado persistente.

**Learn:** [Decisão de proposta Retro](../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="retro-archive"></a>retro archive

```text
bun run sf -- retro archive PROPOSAL_ID --reason TEXT [--author NAME] [--recommendation JSON] [--json]
```

Registra a Decisão de proposta Retro de arquivamento com motivo; não cria Trigger nem Run. Efeito estruturado persistente.

**Learn:** [Decisão de proposta Retro](../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="retro-configure"></a>retro configure

```text
bun run sf -- retro configure PROJECT_ID (--sample N | --since ISO --until ISO) [--json]
```

Configura o gatilho da Task Retro por amostra ou período para um projeto. Efeito persistente.

**Learn:** [Proposta Retro](../learn/queues-and-maintenance.md#proposta-retro)

## <a id="retro-proposals"></a>retro proposals

```text
bun run sf -- retro proposals [--project ID] [--status pending|accepted|rejected|archived] [--json]
```

Lista Propostas Retro com filtros de projeto e status. Somente leitura.

**Learn:** [Proposta Retro](../learn/queues-and-maintenance.md#proposta-retro)

## <a id="retro-reject"></a>retro reject

```text
bun run sf -- retro reject PROPOSAL_ID --reason TEXT [--author NAME] [--recommendation JSON] [--json]
```

Registra a Decisão de proposta Retro de rejeição com motivo; não cria Trigger nem Run. Efeito estruturado persistente.

**Learn:** [Decisão de proposta Retro](../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="retro-show"></a>retro show

```text
bun run sf -- retro show PROPOSAL_ID [--json]
```

Consulta o detalhe de uma Proposta Retro. Somente leitura.

**Learn:** [Proposta Retro](../learn/queues-and-maintenance.md#proposta-retro)

## <a id="retro-trigger"></a>retro trigger

```text
bun run sf -- retro trigger PROJECT_ID [--sample N | --since ISO --until ISO] [--requested-by ACTOR] [--json]
```

Gera uma Proposta Retro para o projeto com gatilho opcional de amostra ou período, sujeita aos limites de manutenção. Efeito persistente; deixa a proposta pendente de decisão humana e não cria Run automaticamente.

**Learn:** [Proposta Retro](../learn/queues-and-maintenance.md#proposta-retro)

## <a id="run-accept"></a>run accept

```text
bun run sf -- run accept RUN_ID [--json]
```

Registra o aceite do Run e verifica as condições dos cinco estados do Modelo de aceite, emitindo eventos de aceite. Efeito persistente.

**Learn:** [Modelo de aceite](../learn/delivery.md#modelo-de-aceite)

## <a id="run-context"></a>run context

```text
bun run sf -- run context RUN_ID [--json]
```

Consulta o Contexto por Run: disponibilidade, versão, checksum, Snapshot de execução e conteúdo finalizado. Somente leitura; retorna código 2 quando indisponível.

**Learn:** [Contexto por Run](../learn/context-and-recovery.md#contexto-por-run)

## <a id="run-create"></a>run create

```text
bun run sf -- run create --project exemplo --task explore --ticket REF (--prompt TEXT | --prompt-file PATH) [--model-tier economy] [--slice SLICE_ID] [--mission MISSION_ID] [--resources KEY[,KEY] | --shared-resource KEY[,KEY]]
```

Enfileira um Run via Orchestrator, com prompt ou arquivo de prompt e requisitos opcionais de recursos compartilhados, recorte e Missão. Efeito persistente; imprime o Run criado.

**Learn:** [Run](../learn/overview.md#run)

## <a id="run-integrate"></a>run integrate

```text
bun run sf -- run integrate RUN_ID [--author NAME] [--reason TEXT] [--branch BRANCH] [--confirm] [--json]
```

Solicita autorização de integração da Entrega integrada em nível compatível com confirmação e política. Efeito estruturado persistente; pode registrar recusa.

**Learn:** [Entrega integrada](../learn/delivery.md#entrega-integrada)

## <a id="run-lineage"></a>run lineage

```text
bun run sf -- run lineage RUN_ID [--json]
```

Consulta a Linhagem do Run, incluindo Runs anteriores e a linhagem de Rework. Somente leitura.

**Learn:** [Linhagem](../learn/context-and-recovery.md#linhagem)

## <a id="run-promote"></a>run promote

```text
bun run sf -- run promote RUN_ID [--author NAME] [--reason TEXT] [--confirm] [--json]
```

Solicita a promoção dev→main do Run; a política recusa a promoção automática e registra o resultado. Efeito estruturado persistente.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="run-proofs"></a>run proofs

```text
bun run sf -- run proofs RUN_ID [--json]
```

Consulta as Provas do Run e a prontidão de aceite e integração vinculadas à Base do projeto. Somente leitura.

**Learn:** [Prova](../learn/context-and-recovery.md#prova)

## <a id="run-publish"></a>run publish

```text
bun run sf -- run publish RUN_ID --environment ENV [--author NAME] [--reason TEXT] [--confirm] [--recommendation JSON] [--json]
```

Solicita autorização de publicação da Entrega publicada no ambiente informado, em nível 4 com confirmação. Efeito estruturado persistente; retorna código 2 se não aceito.

**Learn:** [Entrega publicada](../learn/delivery.md#entrega-publicada)

## <a id="choices-change"></a>choices change

```text
bun run sf -- choices change CHOICE_ID --project ID --answer TEXT --reason TEXT [--author NAME] [--json]
```

Troca a Escolha pela sua opção, em um Rework ou em um novo Run. Efeito persistente.

**Learn:** [Escolha](../learn/dispatcher.md#escolha)

## <a id="choices-keep"></a>choices keep

```text
bun run sf -- choices keep CHOICE_ID --project ID --reason TEXT [--author NAME] [--json]
```

Mantém a Escolha e a tira da lista. Efeito persistente.

**Learn:** [Escolha](../learn/dispatcher.md#escolha)

## <a id="choices-list"></a>choices list

```text
bun run sf -- choices list [--project ID] [--json]
```

Mostra as Escolhas dos agentes e o que já foi respondido. Somente leitura.

**Learn:** [Escolha](../learn/dispatcher.md#escolha)

## <a id="dispatch-ask"></a>dispatch ask

```text
bun run sf -- dispatch ask --project ID --message TEXT [--author NAME] [--json]
```

Envia uma mensagem ao Despachante. O orçamento do projeto paga a resposta. Efeito persistente.

**Learn:** [Despachante](../learn/dispatcher.md#despachante)

## <a id="dispatch-authorize"></a>dispatch authorize

```text
bun run sf -- dispatch authorize COMMAND_ID [--author NAME] [--json]
```

Autoriza um comando que espera e o executa em seu nome. O efeito é o da Operação.

**Learn:** [Despachante](../learn/dispatcher.md#despachante)

## <a id="dispatch-discard"></a>dispatch discard

```text
bun run sf -- dispatch discard COMMAND_ID [--author NAME] [--json]
```

Descarta um comando que espera. Efeito persistente.

**Learn:** [Despachante](../learn/dispatcher.md#despachante)

## <a id="dispatch-list"></a>dispatch list

```text
bun run sf -- dispatch list [--limit N] [--json]
```

Mostra a conversa, as fontes e os comandos. Somente leitura.

**Learn:** [Despachante](../learn/dispatcher.md#despachante)

## <a id="qa-confirm"></a>qa confirm

```text
bun run sf -- qa confirm ASSESSMENT_ID --project ID --reason TEXT [--author NAME] [--json]
```

Confirma as intenções propostas e julga de novo a mesma evidência. Efeito persistente.

**Learn:** [Intenção](../learn/qa.md#intencao)

## <a id="qa-list"></a>qa list

```text
bun run sf -- qa list [--project ID] [--json]
```

Mostra as Avaliações e o veredito de cada uma. Somente leitura.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="qa-report"></a>qa report

```text
bun run sf -- qa report ASSESSMENT_ID --project ID --reason TEXT --confirm [--author NAME] [--json]
```

Cria a Issue com os passos e pede o Rework da entrega. Efeito externo e persistente.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="qa-show"></a>qa show

```text
bun run sf -- qa show ASSESSMENT_ID [--json]
```

Mostra intenções, causas, achados da auditoria e execuções. Somente leitura.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="qa-start"></a>qa start

```text
bun run sf -- qa start --project ID [--run RUN_ID | --pr NUMBER | --address URL] [--spec SPEC_ID] [--plan-file PATH] --reason TEXT [--author NAME] [--json]
```

Começa uma Avaliação. Sem plano nem Spec, o agente propõe as intenções, que ficam como hipótese. Efeito persistente.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="qa-stop"></a>qa stop

```text
bun run sf -- qa stop ASSESSMENT_ID --project ID --reason TEXT [--author NAME] [--json]
```

Para uma Avaliação e cancela os Runs dela. Efeito persistente.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="run-cancel"></a>run cancel

```text
bun run sf -- run cancel RUN_ID --reason TEXT --confirm [--author NAME] [--json]
```

Encerra um Run que ainda não terminou. O Runner perde a autoridade, para o Harness e preserva para recuperação o que não foi entregue. Efeito estruturado persistente.

**Learn:** [Controle de Run](../learn/delivery.md#controle-de-run)

## <a id="run-redirect"></a>run redirect

```text
bun run sf -- run redirect RUN_ID --reason TEXT [--runner RUNNER_ID] [--model MODEL#EFFORT] [--author NAME] [--json]
```

Muda o Runner ou o modelo de um Run na fila. O modelo precisa estar na política do projeto. Efeito estruturado persistente.

**Learn:** [Controle de Run](../learn/delivery.md#controle-de-run)

## <a id="run-request-rework"></a>run request-rework

```text
bun run sf -- run request-rework RUN_ID --reason TEXT --feedback TEXT [--file PATH] [--line N] [--author NAME] [--json]
```

Cria um Rework a partir de feedback humano sobre uma entrega revisada, na mesma branch e no mesmo PR. Efeito estruturado persistente.

**Learn:** [Controle de Run](../learn/delivery.md#controle-de-run)

## <a id="run-respond"></a>run respond

```text
bun run sf -- run respond RUN_ID --reason TEXT (--content JSON | --content-file PATH) [--author NAME] [--json]
```

Cria um novo Run por Resposta humana vinculado ao Run bloqueado, com motivo e conteúdo estruturado em JSON ou arquivo. Efeito estruturado persistente.

**Learn:** [Resposta humana](../learn/context-and-recovery.md#resposta-humana)

## <a id="run-retry"></a>run retry

```text
bun run sf -- run retry RUN_ID [--reason TEXT] [--mission MISSION_ID | --clear-mission] [--author NAME] [--json]
```

Cria um novo Run por Retry vinculado por Linhagem ao Run bloqueado. O Retry herda a Missão do Run anterior; `--mission` troca a Missão e `--clear-mission` a remove. Os dois flags não se combinam. Efeito estruturado persistente.

**Learn:** [Retry](../learn/context-and-recovery.md#retry)

## <a id="run-review"></a>run review

```text
bun run sf -- run review RUN_ID [--json]
```

Consulta a Revisão automatizada do Run, identidade, vínculo ao commit e achados. Somente leitura.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada)

## <a id="run-rework"></a>run rework

```text
bun run sf -- run rework RUN_ID [--json]
```

Consulta o estado de Rework do Run, linhagem e publicação vinculada. Somente leitura.

**Learn:** [Rework](../learn/delivery.md#rework)

## <a id="run-selection"></a>run selection

```text
bun run sf -- run selection RUN_ID [--json]
```

Consulta a decisão de seleção de Runner do Run com estimativa, avaliações e motivos. Somente leitura.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="run-self-maintenance"></a>run self-maintenance

```text
bun run sf -- run self-maintenance RUN_ID [--json]
```

Consulta o estado de Automanutenção do Run, com decisão humana e revisão exigidas. Somente leitura.

**Learn:** [Automanutenção](../learn/delivery.md#automanutencao)

## <a id="run-self-maintenance-approve"></a>run self-maintenance-approve

```text
bun run sf -- run self-maintenance-approve RUN_ID --author NAME --reason TEXT [--commit SHA] [--json]
```

Registra aprovação humana explícita da Automanutenção vinculada ao Run e commit. Efeito estruturado persistente.

**Learn:** [Automanutenção](../learn/delivery.md#automanutencao)

## <a id="run-self-maintenance-reject"></a>run self-maintenance-reject

```text
bun run sf -- run self-maintenance-reject RUN_ID --author NAME --reason TEXT [--commit SHA] [--json]
```

Registra rejeição humana da Automanutenção vinculada ao Run e commit. Efeito estruturado persistente.

**Learn:** [Automanutenção](../learn/delivery.md#automanutencao)

## <a id="run-show"></a>run show

```text
bun run sf -- run show RUN_ID
```

Consulta e imprime os detalhes de um Run, incluindo seleção, contexto, provas, revisão, Rework, linhagem, publicação, orçamento, uso, ofertas, reservas, artefatos e eventos. Somente leitura.

**Learn:** [Run](../learn/overview.md#run)

## <a id="run-usage"></a>run usage

```text
bun run sf -- run usage RUN_ID [--json]
```

Consulta Registros de uso por tentativa e o resumo de custo do Run. Somente leitura.

**Learn:** [Registro de uso por tentativa](../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="run-validation"></a>run validation

```text
bun run sf -- run validation RUN_ID [--json]
```

Consulta o registro da Task Integration validation do Run. Somente leitura.

**Learn:** [Task Integration validation](../learn/context-and-recovery.md#task-integration-validation)

## <a id="run-visual-evidence"></a>run visual-evidence

```text
bun run sf -- run visual-evidence RUN_ID [--json]
```

Lista as Evidências visuais do Run com cenário, dispositivo, dimensões, checksum, vínculo e derivados. Somente leitura.

**Learn:** [Evidência visual](../learn/visual-evidence.md#evidencia-visual)

## <a id="run-visual-review"></a>run visual-review

```text
bun run sf -- run visual-review RUN_ID [--json]
```

Consulta a Revisão visual do Run com referências usadas, capturas, veredito e achados. Somente leitura.

**Learn:** [Revisão visual](../learn/visual-evidence.md#revisao-visual)

## <a id="run-wait"></a>run wait

```text
bun run sf -- run wait RUN_ID [--timeout-seconds 900]
```

Acompanha um Run até o estado terminal, com timeout em segundos, e imprime o resultado; retorna código 0 em sucesso, 2 em encerramento não bem-sucedido e 124 em timeout. Somente leitura.

**Learn:** [Run](../learn/overview.md#run)

## <a id="runner-register"></a>runner register

```text
bun run sf -- runner register --id ID --name NAME --kind personal|dedicated|temporary --profile PERFIL [--host HOST] [--workspace-root PATH] [--tasks T1,T2] [--unmeasured S1,S2] [--max-concurrent-runs N] [--min-free-disk-mb N] [--min-free-memory-mb N] [--max-load-per-cpu N] [--disk-reserve-mb N] [--memory-reserve-mb N]
```

Cadastra ou atualiza um Runner com identidade, tipo, perfil, capacidades, sinais não medidos e margens de capacidade. Efeito persistente no Orchestrator.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="runner-reset-stage"></a>runner reset-stage

```text
bun run sf -- runner reset-stage RUNNER_ID [--reset-by NAME] [--note TEXT] [--json]
```

Redefine explicitamente o Estágio de capacidade do Runner, com responsável e nota opcionais. Efeito persistente; use com confirmação operacional.

**Learn:** [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade)

## <a id="runner-verify-recovery"></a>runner verify-recovery

```text
bun run sf -- runner verify-recovery RUNNER_ID [--verified-by NAME] [--note TEXT] [--json]
```

Registra a verificação explícita de Recuperação de um Runner no Estágio de capacidade `recovery`, com responsável e nota opcionais. Efeito persistente; não cria Run.

**Learn:** [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade)

## <a id="runners"></a>runners

```text
bun run sf -- runners [--json]
```

Lista Runners com perfil, saúde, estágio, concorrência efetiva, reservas de capacidade, recursos pendentes, manifestos e sinais. Somente leitura.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="runs"></a>runs

```text
bun run sf -- runs [--mission MISSION_ID] [--json]
```

Lista Runs, opcionalmente filtrados por Missão. Somente leitura.

**Learn:** [Run](../learn/overview.md#run)

## <a id="settings-clear"></a>settings clear

```text
bun run sf -- settings clear NAME [--author NAME] [--json]
```

Tira uma Configuração da IntraCode do arquivo de ambiente, e o padrão volta a valer no próximo início. Efeito persistente.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="settings-list"></a>settings list

```text
bun run sf -- settings list [--json]
```

Mostra as Configurações da IntraCode, quais são fixas e quais esperam o próximo início. Um segredo aparece só como definido. Somente leitura.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="settings-set"></a>settings set

```text
bun run sf -- settings set NAME [--value TEXT] [--author NAME] [--json]
```

Grava uma Configuração da IntraCode no arquivo de ambiente dos serviços instalados. Um segredo vem do terminal ou da entrada padrão. Vale no próximo início. Efeito persistente.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="skill-check"></a>skill check

```text
bun run sf -- skill check [--path DIRECTORY] [--base REF] [--json]
```

Aplica o gate de qualidade às skills de um repositório local. Com `--base`, também exige versão nova quando o conteúdo muda. Termina com código 1 se alguma falhar. Não fala com o Orchestrator.

**Learn:** [Skill](../learn/context-and-recovery.md#skill)

## <a id="skills"></a>skills

```text
bun run sf -- skills [--project ID] [--json]
```

Mostra quantos Runs podiam carregar cada versão de skill e quantos terminaram com sucesso ou aceitos. Somente leitura.

**Learn:** [Skill](../learn/context-and-recovery.md#skill)

## <a id="slices"></a>slices

```text
bun run sf -- slices [--project ID] [--run RUN_ID] [--json]
```

Lista recortes persistidos da Decomposição com vínculos Issue→Run e Runs Implement. Somente leitura.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="graph"></a>graph

```text
bun run sf -- graph --project ID [--json]
```

Mostra recortes, Issues e Runs ligados por Dependências, com estado, bloqueios abertos e caminho crítico. Somente leitura.

**Learn:** [Dependência](../learn/queues-and-maintenance.md#dependencia)

## <a id="graph-block"></a>graph block

```text
bun run sf -- graph block REF --by REF --project ID --reason TEXT [--remove] [--author ID] [--json]
```

Declara que o primeiro trabalho espera pelo segundo, ou remove uma dependência declarada assim. Uma dependência que fecharia um ciclo é recusada.

**Learn:** [Dependência](../learn/queues-and-maintenance.md#dependencia)

## <a id="graph-complete"></a>graph complete

```text
bun run sf -- graph complete REF --project ID --reason TEXT [--undo] [--author ID] [--json]
```

Declara concluído um trabalho terminado fora da IntraCode e libera o que ele bloqueia. `--undo` retira a declaração.

**Learn:** [Dependência](../learn/queues-and-maintenance.md#dependencia)

## <a id="spec-discuss"></a>spec discuss

```text
bun run sf -- spec discuss [SPEC_ID] --message TEXT [--project ID] [--title TEXT] [--runner RUNNER_ID] [--model MODEL#EFFORT] [--author NAME] [--json]
```

Envia uma mensagem ao arquiteto. Sem `SPEC_ID`, começa uma Spec no projeto informado. Cria um Run Decompose somente leitura.

**Learn:** [Spec](../learn/delivery.md#spec)

## <a id="spec-dispatch"></a>spec dispatch

```text
bun run sf -- spec dispatch SPEC_ID --version N --confirm [--runner RUNNER_ID] [--model MODEL#EFFORT] [--reason TEXT] [--author NAME] [--json]
```

Aprova a versão e cria um Run Implement por Recorte. Repetir o comando não duplica Runs.

**Learn:** [Spec](../learn/delivery.md#spec)

## <a id="spec-list"></a>spec list

```text
bun run sf -- spec list [--project ID] [--json]
```

Lista as Specs mais recentes. Somente leitura.

**Learn:** [Spec](../learn/delivery.md#spec)

## <a id="spec-publish"></a>spec publish

```text
bun run sf -- spec publish SPEC_ID --version N --confirm [--reason TEXT] [--author NAME] [--json]
```

Aprova a versão e cria no GitHub uma Issue com uma sub-Issue por Recorte. Repetir o comando continua de onde parou.

**Learn:** [Spec](../learn/delivery.md#spec)

## <a id="spec-show"></a>spec show

```text
bun run sf -- spec show SPEC_ID [--json]
```

Mostra a versão atual, as perguntas abertas e os Recortes. Somente leitura.

**Learn:** [Spec](../learn/delivery.md#spec)

## <a id="status"></a>status

```text
bun run sf -- status [--json]
```

Consulta o estado geral do Orchestrator: projetos, Runners, Runs por status, métricas, manutenção, filas, reconciliação, Runs e Triggers recentes. Somente leitura.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="trigger-create"></a>trigger create

```text
bun run sf -- trigger create --project ID --task TASK --ticket REF [--prompt TEXT | --prompt-file PATH] [--author NAME] [--priority N] [--model-tier economy|standard|premium] [--runner RUNNER_ID] [--model MODEL#EFFORT] [--disk-mb N] [--memory-mb N] [--cpu-cores N] [--slice SLICE_ID] [--resources KEY[,KEY] | --shared-resource KEY[,KEY]] [--identity KEY] [--reason TEXT] [--origin manual|human-decision|automation] [--source-run RUN_ID] [--source-trigger ID] [--decision-id ID] [--json]
```

Cria um Trigger pelo caminho de Operação estruturada, avalia autonomia e política e pode criar Run vinculado; grava auditoria sanitizada. Efeito persistente.

**Learn:** [Operação estruturada](../learn/delivery.md#operacao-estruturada)

## <a id="triggers"></a>triggers

```text
bun run sf -- triggers [--json]
```

Lista Triggers com vínculo Issue→Run, origem, linhagem e eventos recentes de trigger. Somente leitura.

**Learn:** [Trigger](../learn/overview.md#trigger)

## <a id="usage"></a>usage

```text
bun run sf -- usage [--run RUN_ID] [--project ID] [--mission MISSION_ID] [--task TASK] [--spec SPEC] [--json]
```

Consulta Registros de uso por tentativa e a Agregação de uso com filtros de Run, projeto, Missão, Task ou spec. Somente leitura.

**Learn:** [Agregação de uso](../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="vault-add"></a>vault add

```text
bun run sf -- vault add NAME --project ID --environment test|staging|production --kind credential|api-key|cookies|totp|certificate|variable --origin URL[,URL] [--integration ID] [--username NAME] [--note TEXT] [--file PATH] [--expires DATE] [--author NAME] [--json]
```

Cadastra um segredo no Cofre. O valor vem do terminal, da entrada padrão ou de `--file`, é selado nesta máquina e nunca é impresso. Efeito persistente.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="vault-catalog"></a>vault catalog

```text
bun run sf -- vault catalog [--json]
```

Lista as integrações, o segredo que cada uma usa e o efeito de cada ação. Somente leitura.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="vault-grant"></a>vault grant

```text
bun run sf -- vault grant NAME --project ID --environment NAME --actions ACTION[,ACTION] (--task TASK | --run RUN_ID) [--days N] --reason TEXT --confirm [--author NAME] [--json]
```

Concede ações nomeadas a uma Task ou a um Run, por 1 dia ou até 30. Efeito persistente e auditado.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)

## <a id="vault-list"></a>vault list

```text
bun run sf -- vault list [--project ID] [--json]
```

Mostra os segredos cadastrados, o vencimento e as Concessões, nunca o valor. Somente leitura.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="vault-rekey"></a>vault rekey

```text
bun run sf -- vault rekey [--author NAME] [--json]
```

Sela de novo todos os valores com a chave atual do Broker. Efeito persistente.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="vault-replace"></a>vault replace

```text
bun run sf -- vault replace NAME --project ID --environment NAME [--username NAME] [--note TEXT] [--file PATH] [--expires DATE] [--author NAME] [--json]
```

Troca o valor de um segredo e mantém destino e Concessões. Efeito persistente.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="vault-retire"></a>vault retire

```text
bun run sf -- vault retire NAME --project ID --environment NAME --reason TEXT --confirm [--author NAME] [--json]
```

Apaga o valor e encerra as Concessões. A auditoria fica. Efeito irreversível.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="vault-revoke"></a>vault revoke

```text
bun run sf -- vault revoke GRANT_ID --project ID --reason TEXT [--author NAME] [--json]
```

Encerra uma Concessão. O próximo uso já é recusado. Efeito persistente.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)

## <a id="vault-uses"></a>vault uses

```text
bun run sf -- vault uses [--project ID] [--run RUN_ID] [--json]
```

Mostra cada uso e cada recusa. Somente leitura.

**Learn:** [Cofre](../learn/vault.md#cofre)
