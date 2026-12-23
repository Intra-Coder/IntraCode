# Usar a Superfície MCP em stdio

Ao final desta página, você conversa com o [Orchestrator](../learn/overview.md#orchestrator) por JSON-RPC 2.0 em stdio, lista as ferramentas e chama uma ferramenta pela mesma camada de operações da API e da CLI.

## Antes de começar

- Bun 1.4, `bun install` e `createdb software_factory`.
- PostgreSQL 18 local e Orchestrator ativo em loopback (`bun run orchestrator:dev`, health `curl -fsS http://127.0.0.1:4310/health`).
- Projeto cadastrado (`bun run sf -- project add ...` do [quick start local](local.md)) para chamar ferramentas que criam [Runs](../learn/overview.md#run).
- Para executar o Run criado por `create_trigger`, suba o Runner e o OpenCode 2 do [quick start local](local.md).

`bun run mcp` sobe a [Superfície MCP](../learn/delivery.md#superficie-mcp) em stdio. Cada linha da entrada é uma mensagem JSON-RPC 2.0. Cada linha da saída é uma resposta. Notificações sem `id` não geram linha. O servidor usa `FACTORY_ORCHESTRATOR_URL` (padrão `http://127.0.0.1:4310`) e só aceita URLs de loopback (`127.0.0.1`, `localhost`, `::1`) sem credenciais na URL. Não há autenticação de usuário local nesta fatia. Use um host confiável ([ADR 0062](../adr/0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md)).

As ferramentas de operação têm paridade com a [Operação estruturada](../learn/delivery.md#operacao-estruturada). Cada ferramenta de operação vai para `POST /api/operations` com `actor.surface = "mcp"`. As mesmas regras de política, confirmação, [Autonomia](../learn/delivery.md#autonomia) e auditoria valem para MCP, API e CLI. `natural_language_command` usa `POST /api/commands` e a camada de [Comando em linguagem natural](../learn/delivery.md#comando-em-linguagem-natural). As leituras usam `GET /api/decisions-center` ([Central de decisões](../learn/delivery.md#central-de-decisoes)) e `GET /api/operations` (trilha de operações).

## 1. Suba o Orchestrator

```sh
bun run orchestrator:dev
```

Em outro terminal, confirme a saúde:

```sh
curl -fsS http://127.0.0.1:4310/health
```

## 2. Inicie o servidor MCP em stdio

```sh
bun run mcp
```

O processo fica lendo linhas de JSON-RPC 2.0 do stdin e escrevendo respostas no stdout. A versão de protocolo usada nos exemplos é `2025-06-18`.

## 3. Inicialize a sessão

Envie:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-06-18",
    "capabilities": {},
    "clientInfo": { "name": "local", "version": "1.0.0" }
  }
}
```

Resposta:

```text
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"software-factory-mcp","version":"0.4.0"}}}
```

Em seguida, envie a notificação sem `id`. Ela não gera resposta:

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/initialized",
  "params": {}
}
```

## 4. Liste as ferramentas

Envie:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/list",
  "params": {}
}
```

Os nomes em `result.tools[].name` são:

```text
create_trigger
respond_to_blocked
approve_decision
reject_decision
retry_blocked_run
cancel_operation
pause_implementations
resume_implementations
authorize_integration
authorize_publication
promote_dev_to_main
decide_retro_proposal
natural_language_command
get_decisions_center
list_operations
get_operation
```

Cada ferramenta de operação recebe `projectId`, `actor`, `input`, `branch`, `changeNature`, `confirmation` e `recommendation` conforme o catálogo.

## 5. Chame uma ferramenta

Leia a trilha de operações:

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "list_operations",
    "arguments": {}
  }
}
```

Em um Orchestrator sem operações registradas, a resposta é:

```text
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"[]"}],"structuredContent":[],"isError":false}}
```

Para criar um [Trigger](../learn/overview.md#trigger) e um Run pela ferramenta `create_trigger`:

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "create_trigger",
    "arguments": {
      "projectId": "exemplo",
      "actor": "local",
      "input": {
        "task": "explore",
        "ticketRef": "MINHA-TASK",
        "modelTier": "economy",
        "prompt": "Descreva o que deve ser investigado."
      }
    }
  }
}
```

`actor.surface` é sempre gravado como `mcp`, mesmo que o cliente envie outro valor.

## Resultado completo

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"local","version":"1.0.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_operations","arguments":{}}}' \
  | bun run mcp
```

Saída em um Orchestrator sem operações registradas:

```text
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"software-factory-mcp","version":"0.4.0"}}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"[]"}],"structuredContent":[],"isError":false}}
```

Fora do loopback e sem token, o servidor recusa a URL na inicialização:

```text
Orchestrator URL outside loopback requires FACTORY_ACCESS_TOKEN_FILE
```
