# Superfície MCP, paridade de operações e evolução da autenticação local

O ticket #99 fecha a spec 0.4 com um adaptador MCP fino sobre a mesma camada de operações do
Orchestrator. O adaptador (`apps/mcp`) não cria regra de política, não executa efeitos e não tem
caminho privilegiado: expõe o catálogo de `@software-factory/core` por JSON-RPC 2.0 em stdio,
traduz cada chamada para os endpoints JSON locais do Orchestrator e mantém clientes restritos ao
loopback/confiança local do piloto. Este ADR registra o contrato MCP, a paridade entre API/CLI/MCP
e a evolução planejada de autenticação. Complementa os ADRs 0003, 0005, 0054, 0056, 0057, 0058,
0059, 0060 e 0061.

> O [ADR 0080](0080-acesso-autenticado-pela-tailnet.md) substitui a seção "Evolução da autenticação" e
> a restrição de URL a loopback: uma URL remota é aceita com token e transporte cifrado.

## Contrato de transporte e ferramentas

O processo MCP é um servidor stdio que fala mensagens JSON-RPC 2.0 delimitadas por linha
(`\n`), sem logs em `stdout`. A URL do Orchestrator vem de `FACTORY_ORCHESTRATOR_URL` (padrão
`http://127.0.0.1:4310`) e precisa ser um loopback válido (`127.0.0.1`, `localhost`, `::1` ou
`[::1]`); URL remota, `0.0.0.0`, esquema diferente de HTTP(S) ou credenciais embutidas são
recusadas na inicialização. O Orchestrator mantém o bind em `127.0.0.1` e a recusa de `Host` não
loopback, `Origin` em POST e POST sem `content-type: application/json`.

Métodos MCP suportados:

- `initialize`: negocia `protocolVersion` (`2025-06-18`, `2025-03-26` ou `2024-11-05`; o cliente
  recebe a versão compatível ou `2025-06-18`), anuncia `capabilities.tools` e
  `serverInfo: { name: "software-factory-mcp", version: "0.4.0" }`;
- `notifications/initialized` e demais notificações: sem resposta;
- `ping`: `{}`;
- `tools/list`: devolve as ferramentas do catálogo;
- `tools/call`: executa uma ferramenta e devolve
  `{ content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload,
  isError }`; respostas HTTP 4xx/5xx viram `isError: true` preservando o payload sanitizado do
  Orchestrator, e falhas de transporte viram `isError: true` sem ecoar o corpo da requisição;
- método desconhecido: erro JSON-RPC `-32601`; parse inválido no stdio: `-32700`; requisição
  inválida: `-32600`; ferramenta desconhecida ou parâmetro obrigatório ausente: `-32602`.

O catálogo MCP é derivado de `OPERATION_CATALOG`/`OPERATION_KINDS`: uma ferramenta para cada
operação, com nome em `snake_case` (`create_trigger`, `respond_to_blocked`, `approve_decision`,
`reject_decision`, `retry_blocked_run`, `cancel_operation`, `pause_implementations`,
`resume_implementations`, `authorize_integration`, `authorize_publication`,
`promote_dev_to_main`), mais:

- `natural_language_command`: `{ projectId, command, actor?, branch?, confirmation?,
  recommendation? }`, encaminhado a `POST /api/commands` (interpretação determinística no
  domínio; texto livre nunca vira efeito direto);
- `get_decisions_center`: leitura de `GET /api/decisions-center?projectId=`;
- `list_operations`: leitura de `GET /api/operations` com filtros `projectId`, `kind`, `limit`;
- `get_operation`: leitura de `GET /api/operations/:id`.

As ferramentas de operação aceitam o envelope estruturado (`projectId?`, `actor?`, `input?`,
`branch?`, `changeNature?`, `confirmation?`, `recommendation?`) e sempre chamam
`POST /api/operations` com `kind` fixado pela ferramenta. `actor` pode ser id textual ou objeto;
o adaptador força `actor.surface = "mcp"` (uma superfície declarada pelo cliente é ignorada) e
usa `mcp-client` quando o id não é informado. Nenhuma ferramenta injeta `confirmation`, aplica
efeito local, valida política por conta própria ou aceita `kind` diferente do catálogo.

## Sem bypass de política e paridade entre superfícies

A autoridade continua exclusivamente no Orchestrator (`executeOperation`,
`executeNaturalLanguageCommandOperation` e leituras persistidas). Por isso uma chamada MCP segue
exatamente as mesmas regras da API e da CLI:

- `pause_implementations`/`resume_implementations` exigem autonomia nível 2 na natureza
  `control`, confirmação humana estruturada e motivo sanitizado; sem confirmação respondem
  `requires-confirmation` (HTTP 428, tool `isError: true`) e deixam auditoria sem efeito;
- `authorize_integration` exige nível 3+, confirmação e prova `validation` atual vinculada à base
  observada; nível inferior, prova ausente/obsoleta/conflitante ou branch proibida ficam
  `blocked` sem executar merge;
- `authorize_publication` exige nível 4, ambiente permitido por `allowedEnvironments`,
  confirmação e prova aplicável da entrega aceita; níveis inferiores/ambiente não autorizado
  ficam bloqueados e auditados;
- `promote_dev_to_main` (e `branch: "main"`) é sempre recusado pela proibição permanente, mesmo
  em nível 4 com confirmação;
- `respond_to_blocked` mantém a exigência de motivo e `content` estruturado, cria novo
  Trigger/Run `human-response` sem retomar o bloqueado e deduplica repetições;
- recomendações de modelo/classificador continuam separadas de `effectiveChoice` e nunca
  autorizam efeitos.

Paridade observável significa: para a mesma operação, ator (id), entrada, política/autonomia e
estado de origem, API, CLI e MCP produzem a mesma decisão de política (`accepted`/`blocked`/
`requires-confirmation`), as mesmas `policies`/`alternatives`/`recommendation`/`effectiveChoice`
semanticamente equivalentes, o mesmo resultado e transição persistida (Trigger/Run, regime de
pausa, `run_integrations`, `run_environment_publications`) e auditoria sanitizada em `operations`
mais `operation.recorded`. Os registros de auditoria diferem apenas nos campos naturalmente
distintos por chamada (`id`, `createdAt`, ids gerados e `actor.surface` declarado como `api`,
`cli`, `mcp` ou `web`). A sanitização usa `buildOperationAudit`/`sanitizeOperationValue` com
`FACTORY_GITHUB_TOKEN` como segredo conhecido: segredos são redigidos e chaves de raciocínio
privado são removidas antes de persistir ou responder; o adaptador MCP não registra corpos de
requisição nem segredos em stdout/stderr.

## Evolução da autenticação

O piloto assume host local confiável e não altera a autenticação existente:

- o Orchestrator escuta só em `127.0.0.1`, recusa `Host` não loopback, POST com `Origin` e POST
  sem JSON;
- o adaptador MCP só aceita URL de loopback e não envia `Origin`, credenciais ou tokens; o
  identificador de ator é uma declaração humana auditada (`actor.surface` registra a superfície),
  não uma identidade criptograficamente autenticada;
- segredos de provider/GitHub continuam no ambiente do Orchestrator/Runner e nunca são usados
  como credencial de transporte MCP nem expostos nas respostas.

Evolução planejada, sem quebrar o contrato de operações: (1) quando houver mais de um cliente
local confiável, introduzir um token de capacidade local de curta duração com rotação, aceito
pelo Orchestrator via header dedicado e propagado pelo adaptador MCP, mantendo a recusa de
loopback fora do host e a redação de segredos; (2) para clientes remotos, transportar MCP sobre
HTTP/TLS atrás de autenticação forte (OAuth/OIDC ou mTLS), vincular a identidade autenticada ao
`actor.id` auditado e exigir autorização explícita por superfície; (3) qualquer autenticação
futura deve continuar chamando a mesma camada de operações, sem conceder autonomia, confirmar
operações automaticamente ou criar rotas privilegiadas. Multi-usuário e RBAC completo permanecem
fora do escopo do piloto.

## Verificação

`bun run check` cobre em `apps/mcp`: inicialização e catálogo completo de ferramentas; roteamento
de toda operação para `POST /api/operations` com `actor.surface` forçado a `mcp`; comandos em
linguagem natural para `POST /api/commands`; leituras da central e da trilha de operações;
recusa de URL não loopback; erros JSON-RPC; servidor stdio real por processo; paridade de estado,
decisão de política e auditoria normalizada entre API e MCP para pausa/retomada, criação de
Trigger e comando em linguagem natural; e bloqueios de autonomia, confirmação, validação de
integração e promoção `dev`→`main` sem efeito colateral, com sanitização de segredo e raciocínio
privado. `bun run test:pilot` exercita o adaptador MCP real via stdio contra Orchestrator,
PostgreSQL, Runner e fixtures: criação de Trigger, resposta a bloqueio deduplicada, pausa e
retomada explícitas, comando em linguagem natural (proposta pendente, pausa confirmada, retomada
e criação de Trigger), recusa/execução de integração autorizada em nível 3 com evidência,
recusa/publicação autorizada em nível 4, leitura paritária da central e da trilha de operações e
ausência de segredos ou raciocínio privado em `operations`, `events` e respostas.

## Limites

O adaptador MCP não implementa UI, autenticação multi-usuário, RBAC, transporte HTTP/SSE remoto
nem integração com sistemas de deploy externos. O piloto continua restrito a loopback e
confiança local; qualquer exposição remota exige a evolução de autenticação descrita acima.
