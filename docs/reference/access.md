# Cliente de acesso

Exports públicos de `@software-factory/access`, usado por Runner, CLI e Superfície MCP para alcançar o Orchestrator.

## <a id="createAccessClient"></a>createAccessClient

```ts signature
export declare function createAccessClient(options: AccessClientOptions): AccessClient;
```

Cria o cliente. Lança `Error` quando a URL carrega credenciais, sai do loopback sem token ou sai da Tailnet sem HTTPS, e quando o arquivo do token pode ser lido por outros usuários.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="AccessClient"></a>AccessClient

```ts signature
export interface AccessClient {
  readonly baseUrl: string;
  /** Requests a path of the Orchestrator with the current credential. */
  fetch(pathname: string, init?: RequestInit): Promise<Response>;
  /**
   * Replaces the token file with a new token once half of its life has passed.
   * Returns whether it did. Tokens from the environment are never rotated.
   */
  rotateIfDue(now?: Date): Promise<boolean>;
}
```

Cliente com a credencial atual. `rotateIfDue` troca o arquivo do token na metade da validade.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="AccessClientOptions"></a>AccessClientOptions

```ts signature
export interface AccessClientOptions {
  baseUrl: string;
  /** Reads `FACTORY_ACCESS_TOKEN_FILE` or `FACTORY_ACCESS_TOKEN`. */
  env: Record<string, string | undefined>;
  fetchImpl?: Fetch;
}
```

Endereço do Orchestrator e ambiente de onde a credencial é lida.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="isLoopbackHost"></a>isLoopbackHost

```ts signature
export declare function isLoopbackHost(hostname: string): boolean;
```

Reconhece `127.0.0.1`, `localhost` e `::1`.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="isTailnetHost"></a>isTailnetHost

```ts signature
export declare function isTailnetHost(hostname: string): boolean;
```

Reconhece endereços Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) e nomes `*.ts.net`.

**Learn:** [Runner](../learn/overview.md#runner)
