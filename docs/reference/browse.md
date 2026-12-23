# Navegador do Run

Exports públicos de `@software-factory/browse`, a biblioteca que `apps/browse` usa para abrir a aplicação do projeto em um Chromium limitado às origens autorizadas.

## <a id="openBrowse"></a>openBrowse

```ts signature
export declare function openBrowse(options: BrowseOptions): Promise<Browse>;
```

Abre um Chromium sem página, limitado à origem de `baseUrl` e às de `origins`, e devolve o controle dele. Com `capture`, grava as capturas do contrato; com `tests`, permite salvar testes. Rejeita quando o navegador não inicia.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="Browse"></a>Browse

```ts signature
export interface Browse {
  /** Starts over with a clean profile, in the scenario's device if given. */
  open(address: string, scenario?: string): Promise<string>;
  read(): Promise<string>;
  act(
    action: PageAction,
    target: BrowseTarget,
    value?: string,
  ): Promise<string>;
  /**
   * Uses a granted secret on the page: fills one field, attaches a
   * certificate or adds session cookies. The value is never returned.
   */
  useSecret(input: SecretUse): Promise<string>;
  /** Confirms that something is visible; a saved test needs at least one. */
  expect(target: BrowseTarget): Promise<string>;
  capture(observedResult: string): Promise<string>;
  /** Repeats every step from a clean profile and only then writes the test. */
  saveTest(title: string): Promise<string>;
  close(): Promise<void>;
}
```

Controle do navegador para o agente. `open` recomeça com um perfil limpo e, com `scenario`, no dispositivo dele. `open`, `read`, `act` e `useSecret` devolvem a descrição da página, com segredos ocultos. `capture` exige uma página aberta com um cenário do contrato. `saveTest` exige ao menos um `expect` e só grava o teste depois de repetir os passos em um perfil limpo.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="BrowseOptions"></a>BrowseOptions

```ts signature
export interface BrowseOptions extends SessionOptions {
  /** Where the Run's required captures go. */
  capture?: { contract: VisualCaptureContract; directory: string };
  /** Where a write Task may save tests. */
  tests?: { directory: string };
}
```

Opções de `openBrowse`: a aplicação, as origens, os segredos conhecidos ou concedidos, o contrato de captura com seu diretório e o diretório de testes.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="BrowseTarget"></a>BrowseTarget

```ts signature
export interface BrowseTarget {
  role?: string;
  name?: string;
  label?: string;
  text?: string;
  /** Text of the row, item or region that holds it, when names repeat. */
  within?: string;
}
```

Elemento da página, por papel e nome, rótulo ou texto. `within` limita a busca à linha, ao item ou à região que contém aquele texto.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="PageAction"></a>PageAction

```ts signature
export type PageAction = "click" | "fill" | "press" | "select" | "check";
```

Ação que o agente pode fazer em um elemento.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="startScopedProxy"></a>startScopedProxy

```ts signature
export declare function startScopedProxy(
  origins: readonly string[],
): Promise<ScopedProxy>;
```

Inicia em loopback o proxy por onde o navegador alcança a rede. Só conecta aos pares de host e porta de `origins` e recusa os demais, inclusive em redirecionamentos, frames e WebSockets.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="ScopedProxy"></a>ScopedProxy

```ts signature
export interface ScopedProxy {
  url: string;
  /** Destinations that were refused, oldest first and without paths. */
  refused: string[];
  close(): void;
}
```

Proxy em execução: o endereço, os destinos recusados, do mais antigo ao mais novo e sem caminhos, e o encerramento.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="SecretSource"></a>SecretSource

```ts signature
export interface SecretSource {
  secrets: readonly SecretBinding[];
  /** Asks for a value sealed to this browser. Fails when it was refused. */
  release(input: {
    name: string;
    environment: string;
    origin: string;
    recipient: string;
  }): Promise<SealedValue>;
}
```

Segredos que o navegador pode pedir. `release` devolve o valor selado para a chave daquele navegador e falha quando o uso foi recusado.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)

## <a id="openJourney"></a>openJourney

```ts signature
export declare function openJourney(options: JourneyOptions): Promise<Journey>;
```

Abre a jornada de uma Intenção e registra cada passo e seus sinais. Rejeita quando o navegador não inicia.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="Journey"></a>Journey

```ts signature
export interface Journey {
  read(): Promise<string>;
  /** The screen as a PNG, with secrets covered. */
  look(): Promise<Buffer>;
  act(
    action: PageAction,
    target: BrowseTarget,
    value?: string,
    position?: number,
  ): Promise<string>;
  upload(kind: UploadKind, target: BrowseTarget): Promise<string>;
  useSecret(input: SecretUse): Promise<string>;
  back(): Promise<string>;
  /** Goes to an address as if typed, which counts as a workaround. */
  goTo(address: string): Promise<string>;
  giveUp(lookedFor: readonly string[], reason: string): Promise<string>;
  /** Whether the result appeared or the agent gave up. */
  ended(): boolean;
  /** Ends the journey and writes the evidence. */
  finish(): Promise<QaTrail>;
}
```

Controle de uma jornada. O agente age sobre o que está na tela; ir direto a um endereço conta como desvio. Depois do fim, ou do limite de ações, novas ações são recusadas. `close` grava a evidência.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="JourneyOptions"></a>JourneyOptions

```ts signature
export interface JourneyOptions extends SessionOptions {
  intention: QaIntention;
  /** Where the evidence goes. */
  directory: string;
  /**
   * Whether the application may be used again from zero, to look for a
   * shorter path. Only a disposable one may.
   */
  disposable: boolean;
}
```

Opções de `openJourney`: as da sessão do navegador, a Intenção executada e onde a evidência é gravada.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="UploadKind"></a>UploadKind

```ts signature
export type UploadKind = keyof typeof UPLOADS;
```

Tipo de arquivo de teste que a jornada pode anexar a um campo.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="runAudit"></a>runAudit

```ts signature
export declare function runAudit(options: AuditOptions): Promise<Audit>;
```

Audita a aplicação sem agente: percorre as páginas pelos links, confere os critérios da Spec, roda os comandos do projeto e repete as Regressões de QA. Olha de novo o que falhou antes de relatar.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="Audit"></a>Audit

```ts signature
export interface Audit {
  findings: QaFinding[];
  /** Pages that were looked at. */
  pages: string[];
  /** Checks of the Spec that passed. */
  passed: string[];
}
```

Resultado da auditoria: os achados, as páginas vistas e os critérios da Spec que passaram.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)

## <a id="AuditOptions"></a>AuditOptions

```ts signature
export interface AuditOptions extends SessionOptions {
  /** Where the application begins; the rest is found by its links. */
  starts: readonly string[];
  checks: readonly QaCheck[];
  /** The project's own commands, by the name that a check cites. */
  commands?: Record<string, string>;
  /** Where the commands run, and what they receive besides this process's. */
  directory?: string;
  environment?: Record<string, string>;
  /** Paths that once failed and must go on working. */
  regressions?: readonly QaRegression[];
  /**
   * Whether every button may be pressed to see if it answers. Only a
   * disposable application may be used like that.
   */
  disposable: boolean;
}
```

Opções de `runAudit`: as da sessão do navegador, por onde a aplicação começa, os critérios, os comandos do projeto e os caminhos que não podem voltar a falhar.

**Learn:** [Avaliação de QA](../learn/qa.md#avaliacao-de-qa)
