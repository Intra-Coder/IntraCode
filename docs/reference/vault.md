# Cifra do Cofre

Exports públicos de `@software-factory/vault`, usado pelo Broker e pelo Runner, e de `@software-factory/vault/seal`, que só depende de Web Crypto e também roda no painel e na CLI. As regras de uso de um segredo estão em [Cofre](core/vault.md).

## <a id="generateVaultKey"></a>generateVaultKey

```ts signature
export declare const generateVaultKey: () => Promise<string>;
```

Gera uma linha do arquivo de chaves do Broker.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="createVaultKeyring"></a>createVaultKeyring

```ts signature
export declare function createVaultKeyring(file: string): Promise<VaultKeyring>;
```

Lê o conteúdo do arquivo de chaves do Broker, uma por linha. A primeira sela valores novos; as outras só abrem os antigos. Rejeita quando não há chave ou quando as metades da primeira não combinam.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="VaultKeyring"></a>VaultKeyring

```ts signature
export interface VaultKeyring {
  /** The key that seals new values. */
  keyId: string;
  publicKey: string;
  open(sealed: SealedValue, binding: SecretBinding): Promise<SecretValue>;
}
```

Chaves do Broker em uso. `open` rejeita quando a chave é desconhecida ou quando o valor selado não corresponde ao cadastro.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="createSecretRedactor"></a>createSecretRedactor

```ts signature
export declare function createSecretRedactor(
  values: readonly string[],
): (text: string) => string;
```

Cria a função que troca os valores por `[oculto]` em um texto, também quando aparecem codificados em URL, HTML, JSON, hexadecimal ou base64.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="totpCode"></a>totpCode

```ts signature
export declare function totpCode(seed: string, now: Date): string;
```

Calcula o código da RFC 6238 para o momento, a partir de uma semente base32 ou de um endereço `otpauth`. Lança `Error` quando a semente é inválida.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="SECRET_KINDS"></a>SECRET_KINDS

```ts signature
export declare const SECRET_KINDS: { readonly credential: { readonly label: "Usuário e senha"; readonly fields: readonly [{ readonly name: "username"; readonly label: "Usuário"; readonly public: true; }, { readonly name: "password"; readonly label: "Senha"; }]; }; readonly "api-key": { readonly label: "Chave ou token de API"; readonly fields: readonly [{ readonly name: "token"; readonly label: "Token"; }]; }; readonly cookies: { readonly label: "Cookies de sessão"; readonly fields: readonly [{ readonly name: "cookies"; readonly label: "Cookies em JSON"; }]; }; readonly totp: { readonly label: "Código de duas etapas"; readonly fields: readonly [{ readonly name: "seed"; readonly label: "Semente ou endereço otpauth"; }]; }; readonly certificate: { readonly label: "Certificado A1"; readonly fields: readonly [{ readonly name: "file"; readonly label: "Arquivo .pfx"; readonly file: true; }, { readonly name: "password"; readonly label: "Senha do certificado"; }]; }; readonly variable: { readonly label: "Variável de ambiente"; readonly fields: readonly [{ readonly name: "value"; readonly label: "Valor"; }]; }; };
```

Tipos de segredo, com o rótulo e os campos de cada um.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="SecretKind"></a>SecretKind

```ts signature
export type SecretKind = keyof typeof SECRET_KINDS;
```

Tipo de segredo do Cofre.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="SecretValue"></a>SecretValue

```ts signature
export type SecretValue = Record<string, string>;
```

Campos de um segredo, por nome.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="SecretBinding"></a>SecretBinding

```ts signature
export interface SecretBinding {
  projectId: string;
  environment: string;
  name: string;
  kind: SecretKind;
  /** The integration that uses it, or null when a browser does. */
  integration: string | null;
  /** The only places the value may be sent to. */
  origins: readonly string[];
}
```

Fatos que o selo autentica: projeto, ambiente, nome, tipo, integração e origens. Mudar um deles torna o valor ilegível.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="SealedValue"></a>SealedValue

```ts signature
export interface SealedValue {
  keyId: string;
  /** Encapsulated key and ciphertext, in base64url. */
  enc: string;
  ct: string;
}
```

Valor selado, com o identificador da chave que o abre.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="sealSecret"></a>sealSecret

```ts signature
export declare function sealSecret(
  publicKey: string,
  binding: SecretBinding,
  value: SecretValue,
): Promise<SealedValue>;
```

Sela um valor para o dono da chave privada, vinculado aos fatos do cadastro.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="createRecipient"></a>createRecipient

```ts signature
export declare function createRecipient(privateKey?: string): Promise<Recipient>;
```

Cria quem abre valores selados, com uma chave nova ou com `privateKey`. Rejeita uma chave malformada.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="Recipient"></a>Recipient

```ts signature
export interface Recipient {
  keyId: string;
  publicKey: string;
  /** Fails when the value was sealed for another key or other facts. */
  open(sealed: SealedValue, binding: SecretBinding): Promise<SecretValue>;
  /** Only the Broker writes it down, once, when a key is generated. */
  exportPrivateKey(): Promise<string>;
}
```

Quem abre valores selados: o Broker, ou um navegador em uma única entrega. `open` rejeita um valor selado para outra chave ou com outros fatos.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="vaultKeyId"></a>vaultKeyId

```ts signature
export declare function vaultKeyId(publicKey: string): Promise<string>;
```

Identificador curto de uma chave pública, para uma pessoa comparar.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="secretValueProblem"></a>secretValueProblem

```ts signature
export declare function secretValueProblem(
  kind: SecretKind,
  value: SecretValue,
): string | null;
```

Diz por que os campos não formam um segredo daquele tipo, ou `null`.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="hiddenParts"></a>hiddenParts

```ts signature
export declare function hiddenParts(kind: SecretKind, value: SecretValue): string[];
```

Partes do valor que nenhum texto pode mostrar. O nome de usuário e o conteúdo de um arquivo ficam fora.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="WORKTREE_ORIGIN"></a>WORKTREE_ORIGIN

```ts signature
export declare const WORKTREE_ORIGIN: "worktree:";
```

Origem que representa a aplicação servida pela worktree do Run, cuja porta muda a cada vez.

**Learn:** [Cofre](../learn/vault.md#cofre)
