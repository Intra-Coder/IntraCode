# Ferramentas MCP

Ferramentas que a [Superfície MCP](../learn/delivery.md#superficie-mcp) oferece em `tools/list`. O servidor sobe com `bun run mcp`; para ligar um cliente, siga [Conectar um cliente MCP](../guides/conectar-cliente-mcp.md).

## Envelope das operações

Cada [Operação estruturada](../learn/delivery.md#operacao-estruturada) é uma ferramenta com o mesmo nome, com `_` no lugar de `-`. Os argumentos são:

| Argumento | Conteúdo |
| --- | --- |
| `projectId` | Projeto da operação. |
| `actor` | Pessoa que pede, como texto ou `{ "id": "..." }`. A superfície gravada é sempre `mcp`. |
| `input` | Campos da operação. A coluna **Obrigatórios** lista os que não podem faltar; `tools/list` traz os opcionais. |
| `confirmation` | `{ "confirmed": true, "by": "..." }`. Sem ela, uma operação que exige confirmação devolve `requires-confirmation` e espera na [Central de decisões](../learn/delivery.md#central-de-decisoes). |
| `branch`, `changeNature` | Branch de integração e natureza da mudança, para a [Decisão de política](../learn/delivery.md#decisao-de-politica). |
| `recommendation` | Recomendação de um modelo. Nunca autoriza um efeito. |

## Ferramentas de operação

**Autonomia** é o nível mínimo de [Autonomia](../learn/delivery.md#autonomia) do projeto; quando a operação cria um Run, vale o mínimo da Task se for maior. Uma ferramenta com **só pessoa** aparece na lista, mas o Orchestrator a recusa pela superfície `mcp`: use o painel ou a CLI.

| Ferramenta | Operação | Obrigatórios | Autonomia | Confirmação |
| --- | --- | --- | --- | --- |
| `create_trigger` | Criar Trigger | `task`, `ticketRef` | 0 | não |
| `respond_to_blocked` | Responder a bloqueio | `runId`, `reason`, `content` | 1 | não |
| `approve_decision` | Aprovar decisão | `decisionId`, `reason` | 2 | não |
| `reject_decision` | Rejeitar decisão | `decisionId`, `reason` | 1 | não |
| `retry_blocked_run` | Repetir Run bloqueado | `runId` | 0 | não |
| `cancel_operation` | Cancelar operação | `operationId`, `reason` | 1 | sim |
| `pause_implementations` | Pausar implementações | `reason` | 2 | sim |
| `resume_implementations` | Retomar implementações | `reason` | 2 | sim |
| `authorize_integration` | Autorizar integração | `runId` | 3 | sim |
| `authorize_publication` | Autorizar publicação | `runId`, `environment` | 4 | sim |
| `promote_dev_to_main` | Promover dev para main | `reason` | 4 | sempre recusada |
| `decide_retro_proposal` | Decidir proposta Retro | `proposalId`, `decision`, `reason` | 2 | não |
| `set_work_dependency` | Definir dependência | `blocked`, `blocker`, `reason` | 1 | não |
| `set_work_completion` | Declarar trabalho concluído | `ref`, `reason` | 1 | não |
| `cancel_run` | Cancelar Run | `runId`, `reason` | 1 | sim |
| `redirect_run` | Redirecionar Run | `runId`, `reason` | 1 | não |
| `request_rework` | Pedir Rework | `runId`, `feedback`, `reason` | 1 | não |
| `discuss_spec` | Planejar com o arquiteto | `message` | 0 | não |
| `publish_spec` | Publicar Spec | `specId`, `version` | 1 | sim |
| `dispatch_spec` | Despachar Spec | `specId`, `version` | 1 | sim |
| `open_ci_experiment` | Abrir experimento de CI | `pipeline`, `metric`, `hypothesis` | 0 | não |
| `close_ci_experiment` | Fechar experimento de CI | `experimentId`, `commit` | 1 | sim |
| `grant_secret` | Conceder uso de segredo | `secretId`, `actions`, `reason` | 0 | só pessoa |
| `revoke_secret_grant` | Revogar concessão de segredo | `grantId`, `reason` | 0 | não |
| `retire_secret` | Apagar segredo | `secretId`, `reason` | 0 | só pessoa |
| `set_variable` | Definir variável de ambiente | `name`, `value`, `reason` | 0 | só pessoa |
| `remove_variable` | Remover variável de ambiente | `name`, `reason` | 0 | só pessoa |
| `start_qa` | Avaliar com QA | `reason` | 0 | não |
| `confirm_qa` | Confirmar intenções | `assessmentId`, `reason` | 0 | só pessoa |
| `report_qa` | Pedir correção do QA | `assessmentId`, `reason` | 2 | sim |
| `stop_qa` | Parar avaliação de QA | `assessmentId`, `reason` | 0 | não |
| `review_choice` | Revisar escolha do agente | `choiceId`, `decision`, `reason` | 1 | só pessoa |

`promote_dev_to_main` existe para registrar o pedido: promover `dev` para `main` é ato humano fora da IntraCode. As Intenções que `start_qa` envia em `plan` valem como hipótese até uma pessoa confirmá-las.

## Comando e leituras

| Ferramenta | Argumentos | Efeito |
| --- | --- | --- |
| `natural_language_command` | `projectId` e `command`; aceita `actor`, `branch`, `confirmation` e `recommendation` | Interpreta um [Comando em linguagem natural](../learn/delivery.md#comando-em-linguagem-natural) e executa a operação proposta. |
| `get_decisions_center` | aceita `projectId` | Lê a Central de decisões. |
| `list_operations` | aceita `projectId`, `kind` e `limit` | Lista a trilha de operações. |
| `get_operation` | `operationId` | Lê um registro da trilha. |

## Erros

| Resposta | Quando |
| --- | --- |
| `-32700` | A linha não é JSON. |
| `-32600` | A requisição não é JSON-RPC 2.0 válida. |
| `-32601` | O método é desconhecido. |
| `-32602` | A ferramenta é desconhecida ou falta um argumento obrigatório. |
| `isError: true` | O Orchestrator recusou a chamada ou não respondeu. |
