# Conectar um cliente MCP

Você conecta um cliente MCP ao adaptador stdio do Orchestrator em loopback. Ao final, o cliente lista ferramentas, lê a central e executa Operações estruturadas com a mesma política, confirmação e auditoria da API e da CLI.

## Antes de começar

- O Orchestrator está no ar em um endereço de loopback. O adaptador é uma [Superfície MCP](../learn/delivery.md#superficie-mcp) sobre as mesmas [Operações estruturadas](../learn/delivery.md#operacao-estruturada) e a mesma [Central de decisões](../learn/delivery.md#central-de-decisoes) do [Orchestrator](../learn/overview.md#orchestrator).
- O projeto consumidor está cadastrado. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md).
- O cliente MCP suporta servidor stdio JSON-RPC 2.0 delimitado por linha.
- Você entende [Decisão de política](../learn/delivery.md#decisao-de-politica), [Autonomia](../learn/delivery.md#autonomia) e [Comando em linguagem natural](../learn/delivery.md#comando-em-linguagem-natural).

## Passos

### 1. Aponte o adaptador para o Orchestrator local

O adaptador lê [`FACTORY_ORCHESTRATOR_URL`](../reference/environment.md#FACTORY_ORCHESTRATOR_URL). O padrão é `http://127.0.0.1:4310`. Uma URL fora do loopback exige um token; veja [expor na Tailnet](expor-na-tailnet.md). URLs com credenciais e esquemas diferentes de HTTP(S) são recusados na inicialização.

```sh
export FACTORY_ORCHESTRATOR_URL=http://127.0.0.1:4310
```

O processo fala JSON-RPC 2.0 por `stdin` e `stdout`. Ele não escreve logs em `stdout`.

### 2. Configure o cliente stdio

O exemplo abaixo é um bloco genérico de configuração de cliente MCP. Ajuste o caminho absoluto para o checkout da IntraCode.

```json
{
  "mcpServers": {
    "software-factory": {
      "command": "bun",
      "args": ["run", "mcp"],
      "cwd": "/caminho/absoluto/para/software-factory",
      "env": {
        "FACTORY_ORCHESTRATOR_URL": "http://127.0.0.1:4310"
      }
    }
  }
}
```

O comando do servidor é `bun run mcp`. Ele é um adaptador fino: não aplica política, não confirma operações e não grava auditoria por conta própria.

### 3. Faça o handshake e liste as ferramentas

O protocolo aceita `2025-06-18`, `2025-03-26` e `2024-11-05`. O servidor responde com a versão compatível; para uma versão desconhecida, responde `2025-06-18`.

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"meu-cliente","version":"1.0.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  | bun run mcp
```

A notificação `notifications/initialized` não produz resposta. O `tools/list` devolve as ferramentas derivadas do catálogo de operações e as leituras da central:

```text
create_trigger, respond_to_blocked, approve_decision, reject_decision,
retry_blocked_run, cancel_operation, pause_implementations, resume_implementations,
authorize_integration, authorize_publication, promote_dev_to_main,
decide_retro_proposal, natural_language_command, get_decisions_center,
list_operations, get_operation
```

`ping` devolve `{}`. Um método desconhecido devolve erro JSON-RPC `-32601`; JSON inválido devolve `-32700`; requisição inválida devolve `-32600`; ferramenta desconhecida ou argumento obrigatório ausente devolve `-32602`.

### 4. Chame ferramentas de leitura e de operação

Uma leitura da central usa `tools/call` com `get_decisions_center`:

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "get_decisions_center",
    "arguments": {
      "projectId": "exemplo"
    }
  }
}
```

Uma mutação usa o nome da operação em `snake_case` e o envelope estruturado em `arguments`. O ator pode ser texto ou objeto; o adaptador força `actor.surface` para `mcp`. A confirmação é explícita e nunca é injetada pelo adaptador.

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "pause_implementations",
    "arguments": {
      "projectId": "exemplo",
      "actor": { "id": "operador-mcp", "surface": "api" },
      "input": { "reason": "drenar fila de revisão" },
      "confirmation": { "confirmed": true, "by": "operador-mcp" }
    }
  }
}
```

O resultado de `tools/call` tem `content` com o payload em texto, `structuredContent` com o mesmo payload e `isError`. Respostas HTTP 4xx/5xx do Orchestrator viram `isError: true` sem esconder o payload sanitizado. Sem `confirmation`, uma operação privilegiada devolve `requires-confirmation` com `isError: true` e deixa a pendência na central. Recomendações enviadas em `recommendation` ficam separadas da escolha efetiva e nunca autorizam efeito.

Para comando em linguagem natural, use `natural_language_command` com `projectId` e `command`. Ele encaminha para o mesmo contrato de `command` da CLI e da API.

### 5. Envie uma sessão de teste por stdio

O adaptador lê uma mensagem JSON por linha. Ao fechar o `stdin`, o processo termina.

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"meu-cliente","version":"1.0.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_decisions_center","arguments":{"projectId":"exemplo"}}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_operations","arguments":{"projectId":"exemplo","limit":5}}}' \
  | bun run mcp
```

### 6. Conheça os limites do piloto

- Em loopback sem autenticação, o `actor.id` é uma declaração humana auditada. Com token, o Orchestrator usa a identidade do token e ignora a declarada.
- Não há papéis por operador: todo operador autenticado alcança as mesmas operações, sujeitas à política do projeto.
- O adaptador não envia `Origin`. O Orchestrator recusa `Host` fora da lista permitida e POST sem JSON ou com `Origin`.
- Ferramentas de operação usam `POST /api/operations`; `natural_language_command` usa `POST /api/commands`; as leituras usam `GET /api/decisions-center`, `GET /api/operations` e `GET /api/operations/:id`. Não existe caminho privilegiado.
- Erros de transporte viram `isError: true` sem ecoar o corpo da requisição.

## Resultado completo

```sh
export FACTORY_ORCHESTRATOR_URL=http://127.0.0.1:4310

printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"meu-cliente","version":"1.0.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_decisions_center","arguments":{"projectId":"exemplo"}}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_operations","arguments":{"projectId":"exemplo","limit":5}}}' \
  | bun run mcp
```

<details>
<summary>Ver forma das respostas JSON-RPC</summary>

A resposta de `initialize` é exata:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-06-18",
    "capabilities": { "tools": {} },
    "serverInfo": { "name": "software-factory-mcp", "version": "0.4.0" }
  }
}
```

Cada `tools/call` produz uma linha JSON com `result.content`, `result.structuredContent` e `result.isError`. O conteúdo de `structuredContent` é exatamente o payload sanitizado do Orchestrator; os campos variam conforme o estado do projeto. Exemplo de formato:

```text
{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\"generatedAt\":\"...\",\"blockedRuns\":[]}"}],"structuredContent":{"generatedAt":"...","blockedRuns":[]},"isError":false}}
```

</details>
