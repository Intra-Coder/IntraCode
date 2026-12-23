# Servidor de ferramentas MCP

Exports públicos de `@software-factory/tool-server`, o protocolo MCP em stdio comum a `apps/mcp`, `apps/browse` e `apps/integrations`. As ferramentas que a Superfície MCP oferece estão em [Ferramentas MCP](mcp.md).

## <a id="createToolServer"></a>createToolServer

```ts signature
export declare function createToolServer(options: ToolServerOptions): JsonRpcHandler;
```

Cria o handler JSON-RPC 2.0 de um servidor de ferramentas, com `initialize`, `ping`, `tools/list` e `tools/call`. Responde `-32600` para requisição inválida, `-32601` para método desconhecido e `-32602` para ferramenta desconhecida ou argumento inválido. Uma exceção em `call` vira resultado com `isError: true`.

**Learn:** [Superfície MCP](../learn/delivery.md#superficie-mcp)

## <a id="ToolServerOptions"></a>ToolServerOptions

```ts signature
export interface ToolServerOptions {
  name: string;
  version: string;
  /** Tool definitions, exactly as `tools/list` returns them. */
  tools: readonly Fields[];
  /** Why the arguments cannot be used, or null. */
  invalidArguments?(tool: string, args: Fields): string | null;
  /** Returns the result of `tools/call`. An exception becomes a tool error. */
  call(tool: string, args: Fields): Promise<Fields>;
}
```

Nome, versão e ferramentas do servidor, a validação opcional dos argumentos e a função que executa cada chamada.

**Learn:** [Superfície MCP](../learn/delivery.md#superficie-mcp)

## <a id="JsonRpcHandler"></a>JsonRpcHandler

```ts signature
export type JsonRpcHandler = (message: unknown) => Promise<Fields | null>;
```

Função que responde a uma mensagem JSON-RPC. Uma notificação recebe `null`.

**Learn:** [Superfície MCP](../learn/delivery.md#superficie-mcp)

## <a id="serveStdio"></a>serveStdio

```ts signature
export declare function serveStdio(
  handler: JsonRpcHandler,
  input?: NodeJS.ReadableStream,
  output?: NodeJS.WritableStream,
): Promise<void>;
```

Lê uma mensagem por linha, responde na ordem e termina quando a entrada acaba. Uma linha que não é JSON recebe o erro `-32700`.

**Learn:** [Superfície MCP](../learn/delivery.md#superficie-mcp)

## <a id="MCP_PROTOCOL_VERSION"></a>MCP_PROTOCOL_VERSION

```ts signature
export declare const MCP_PROTOCOL_VERSION: "2025-06-18";
```

Versão do protocolo MCP usada quando o cliente pede uma desconhecida.

**Learn:** [Superfície MCP](../learn/delivery.md#superficie-mcp)
