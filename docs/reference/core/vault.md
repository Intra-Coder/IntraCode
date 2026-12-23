# Cofre

Quem pode usar um segredo, em que ação e até quando. A decisão está no [ADR 0094](../../adr/0094-cofre-e-broker.md).

## <a id="SECRET_ENVIRONMENTS"></a>SECRET_ENVIRONMENTS

```ts signature
export declare const SECRET_ENVIRONMENTS: readonly ["test", "staging", "production"];
```

Ambientes de um segredo. Em `production` só há leitura.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="SecretEnvironment"></a>SecretEnvironment

```ts signature
export type SecretEnvironment = (typeof SECRET_ENVIRONMENTS)[number];
```

Um dos ambientes de `SECRET_ENVIRONMENTS`.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="MAX_SECRET_GRANT_DAYS"></a>MAX_SECRET_GRANT_DAYS

```ts signature
export declare const MAX_SECRET_GRANT_DAYS: 30;
```

Prazo máximo de uma Concessão, em dias.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="SECRET_EXPIRY_WARNING_DAYS"></a>SECRET_EXPIRY_WARNING_DAYS

```ts signature
export declare const SECRET_EXPIRY_WARNING_DAYS: 30;
```

Antecedência, em dias, do aviso de vencimento de um segredo.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="SecretGrant"></a>SecretGrant

```ts signature
export interface SecretGrant {
  id: string;
  secretId: string;
  /** Runs of this Task, or one Run only. */
  task: TaskKind;
  runId: string | null;
  /** Exact names; a grant never covers what it does not list. */
  actions: string[];
  expiresAt: string;
  revokedAt: string | null;
  reason: string;
  grantedBy: string;
  grantedAt: string;
}
```

Permissão que uma pessoa deu para usar um segredo em ações nomeadas.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="SECRET_REFUSALS"></a>SECRET_REFUSALS

```ts signature
export declare const SECRET_REFUSALS: { readonly "run-not-active": "o Run não está mais em execução"; readonly "secret-expired": "o segredo venceu; substitua o valor"; readonly "production-is-read-only": "em produção só há leitura"; readonly "browser-runs-project-code": "este navegador abre código da worktree e só recebe segredos do ambiente test"; readonly "not-granted": "ninguém concedeu esta ação a este Run"; readonly "grant-revoked": "a concessão foi revogada"; readonly "grant-expired": "a concessão venceu"; readonly "external-text": "o pedido deste Run veio do GitHub; a concessão precisa nomear este Run"; readonly "needs-named-run": "esta ação gera custo, expõe algo ou destrói dados; a concessão precisa nomear este Run"; };
```

Motivos de recusa e a frase que o agente e a pessoa leem.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="SecretRefusal"></a>SecretRefusal

```ts signature
export type SecretRefusal = keyof typeof SECRET_REFUSALS;
```

Um dos motivos de `SECRET_REFUSALS`.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="evaluateSecretUse"></a>evaluateSecretUse

```ts signature
export declare function evaluateSecretUse(input: {
  run: { id: string; task: TaskKind; active: boolean; externalText: boolean };
  secret: { environment: SecretEnvironment; expiresAt: string | null };
  grants: readonly SecretGrant[];
  action: string;
  effect: "read" | "write" | "destructive";
  /** A grant for the whole Task is not enough for this action. */
  namedRun?: boolean;
  now: Date;
}):
  | { ok: true; grantId: string }
  | { ok: false; reason: SecretRefusal; grantId: string | null };
```

Decide se um Run pode fazer uma ação com um segredo neste momento. Na recusa, diz o motivo e a Concessão mais próxima.

**Learn:** [Concessão de segredo](../../learn/vault.md#concessao-de-segredo)

## <a id="variableNameProblem"></a>variableNameProblem

```ts signature
export declare function variableNameProblem(name: string): string | null;
```

Diz por que um nome não serve para uma Variável do projeto, ou null. Recusa nomes que mudam como um programa roda e o prefixo das contas de teste.

**Learn:** [Conta de teste](../../learn/vault.md#conta-de-teste)

## <a id="seedVariables"></a>seedVariables

```ts signature
export declare function seedVariables(account: string): {
  username: string;
  password: string;
};
```

Nomes das variáveis em que o seed do projeto recebe uma Conta de teste.

**Learn:** [Conta de teste](../../learn/vault.md#conta-de-teste)

## <a id="ExpectedVariable"></a>ExpectedVariable

```ts signature
export interface ExpectedVariable {
  name: string;
  comment: string | null;
  example: string | null;
}
```

Um nome que o projeto declara no `.env.example`, com o comentário acima dele e o valor de exemplo.

**Learn:** [Variável do projeto](../../learn/vault.md#variavel-do-projeto)

## <a id="parseEnvExample"></a>parseEnvExample

```ts signature
export declare function parseEnvExample(text: string): ExpectedVariable[];
```

Lê um `.env.example`: nomes, comentários e exemplos. Um exemplo que parece credencial é omitido.

**Learn:** [Variável do projeto](../../learn/vault.md#variavel-do-projeto)
