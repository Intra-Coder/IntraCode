# Cofre

Valores selados, Concessões e auditoria de uso. Nenhuma leitura devolve o valor, nem selado. A decisão está no [ADR 0094](../../adr/0094-cofre-e-broker.md).

## <a id="VaultSecret"></a>VaultSecret

```ts signature
export interface VaultSecret {
  id: string;
  projectId: string;
  environment: SecretEnvironment;
  name: string;
  kind: string;
  /** The integration that uses it, or null when a browser does. */
  integration: string | null;
  origins: string[];
  /** Readable by everyone, agents included: who a test account is. */
  note: string | null;
  version: number;
  keyId: string;
  expiresAt: string | null;
  registeredBy: string;
  registeredAt: string;
  replacedAt: string | null;
  replacedBy: string | null;
  grants: SecretGrant[];
}
```

O que se sabe de um segredo cadastrado. Nunca traz o valor.

**Learn:** [Cofre](../../learn/vault.md#cofre)

## <a id="SealedSecret"></a>SealedSecret

```ts signature
export interface SealedSecret {
  keyId: string;
  enc: string;
  ct: string;
}
```

Valor selado para a chave pública do Broker, na forma guardada pelo banco.

**Learn:** [Cofre](../../learn/vault.md#cofre)

## <a id="VaultUse"></a>VaultUse

```ts signature
export interface VaultUse {
  id: number;
  at: string;
  projectId: string;
  secretId: string;
  secretName: string;
  environment: string;
  secretVersion: number;
  grantId: string | null;
  actor: string;
  runId: string | null;
  action: string;
  /** `started` stays only when the Orchestrator ended in the middle. */
  outcome: "started" | "done" | "failed" | "refused";
  detail: string | null;
}
```

Um uso, ou uma recusa, na auditoria.

**Learn:** [Cofre](../../learn/vault.md#cofre)

## <a id="SecretUseDecision"></a>SecretUseDecision

```ts signature
export type SecretUseDecision =
  | { ok: true; useId: number; secret: VaultSecret; sealed: SealedSecret }
  | { ok: false; reason: SecretRefusal };
```

Resultado de um pedido de uso, já gravado na auditoria.

**Learn:** [Cofre](../../learn/vault.md#cofre)

## <a id="ProjectVariable"></a>ProjectVariable

```ts signature
export interface ProjectVariable {
  name: string;
  value: string;
  updatedBy: string;
  updatedAt: string;
}
```

Uma variável legível do projeto. As secretas ficam no Cofre.

**Learn:** [Variável do projeto](../../learn/vault.md#variavel-do-projeto)

## <a id="FactorySettingChange"></a>FactorySettingChange

```ts signature
export interface FactorySettingChange {
  at: string;
  name: string;
  /** The services whose files changed. */
  services: string[];
  cleared: boolean;
  actor: string;
  surface: string;
}
```

Quem mudou uma Configuração da IntraCode e em quais serviços. Nunca o valor.

**Learn:** [Variável do projeto](../../learn/vault.md#variavel-do-projeto)
