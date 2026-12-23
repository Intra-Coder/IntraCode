# Acesso autenticado

Identidade, tokens e autorização de requisições ao Orchestrator. A decisão está no [ADR 0080](../../adr/0080-acesso-autenticado-pela-tailnet.md).

## <a id="AccessSubject"></a>AccessSubject

```ts signature
export type AccessSubject =
  | { kind: "runner"; runnerId: string }
  | { kind: "operator"; operatorId: string; surface: AccessSurface };
```

Quem uma requisição representa depois que a credencial foi verificada: um Runner ou um operador com sua superfície.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="ACCESS_SURFACES"></a>ACCESS_SURFACES

```ts signature
export declare const ACCESS_SURFACES: readonly ["api", "cli", "mcp", "web"];
```

Superfícies que um token de operador pode representar.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="AccessSurface"></a>AccessSurface

```ts signature
export type AccessSurface = (typeof ACCESS_SURFACES)[number];
```

Uma das superfícies de `ACCESS_SURFACES`.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="AccessTokenRecord"></a>AccessTokenRecord

```ts signature
export interface AccessTokenRecord {
  id: string;
  subject: AccessSubject;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  rotatedFrom: string | null;
}
```

Dados persistidos de um token. Contém o hash, nunca o segredo.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="AccessRefusalReason"></a>AccessRefusalReason

```ts signature
export type AccessRefusalReason =
  | "missing-token"
  | "malformed-token"
  | "unknown-token"
  | "expired-token"
  | "revoked-token"
  | "other-runner"
  | "route-not-allowed";
```

Motivo legível por máquina de uma recusa de acesso.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="DEFAULT_RUNNER_TOKEN_TTL_MS"></a>DEFAULT_RUNNER_TOKEN_TTL_MS

```ts signature
export declare const DEFAULT_RUNNER_TOKEN_TTL_MS: number;
```

Validade padrão do token de um Runner: 24 horas.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="DEFAULT_OPERATOR_TOKEN_TTL_MS"></a>DEFAULT_OPERATOR_TOKEN_TTL_MS

```ts signature
export declare const DEFAULT_OPERATOR_TOKEN_TTL_MS: number;
```

Validade padrão do token de um operador: 12 horas.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="MAX_ACCESS_TOKEN_TTL_MS"></a>MAX_ACCESS_TOKEN_TTL_MS

```ts signature
export declare const MAX_ACCESS_TOKEN_TTL_MS: number;
```

Maior validade aceita para um token: 30 dias.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="ACCESS_TOKEN_ROTATION_GRACE_MS"></a>ACCESS_TOKEN_ROTATION_GRACE_MS

```ts signature
export declare const ACCESS_TOKEN_ROTATION_GRACE_MS: number;
```

Tempo em que o token anterior continua válido depois de uma troca: 5 minutos.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="issueAccessToken"></a>issueAccessToken

```ts signature
export declare function issueAccessToken(input: {
  subject: AccessSubject;
  now: Date;
  ttlMs?: number;
  rotatedFrom?: string;
}): { token: string; record: AccessTokenRecord };
```

Cria um token e o registro que pode ser persistido. O segredo aparece somente em `token`. Lança `Error` quando o identificador é inválido ou a validade fica fora de 1 minuto a 30 dias.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="parseBearerToken"></a>parseBearerToken

```ts signature
export declare function parseBearerToken(
  header: string | null,
):
  | { ok: true; id: string; token: string }
  | { ok: false; reason: "missing-token" | "malformed-token" };
```

Lê o identificador do token em um cabeçalho `Authorization` sem confiar no restante.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="verifyAccessToken"></a>verifyAccessToken

```ts signature
export declare function verifyAccessToken(
  token: string,
  record: AccessTokenRecord | null,
  now: Date,
):
  | { ok: true; subject: AccessSubject }
  | { ok: false; reason: AccessRefusalReason };
```

Compara o segredo com o hash em tempo constante e recusa registro ausente, revogado ou expirado.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="authorizeAccess"></a>authorizeAccess

```ts signature
export declare function authorizeAccess(input: {
  subject: AccessSubject;
  method: string;
  path: string;
  /** The query, which decides whose Runs a list holds. */
  search?: string;
  runnerIds: readonly unknown[];
}): { ok: true } | { ok: false; reason: AccessRefusalReason };
```

Decide se a identidade pode fazer a requisição. Um Runner só alcança rotas de execução e só pode citar o próprio `runnerId`; toda escrita precisa citá-lo.

**Learn:** [Runner](../../learn/overview.md#runner)
