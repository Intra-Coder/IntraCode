# Integração com o GitHub

Exports públicos de `@software-factory/github` para configuração do GitHub, identidade de Triggers, polling, publicação de Decomposição, pull requests em rascunho e comentários de bloqueio e de Revisão automatizada (blocked, config, contracts, decomposition, draft-pr, http, identity, poll e review-comment). Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="renderBlockedComment"></a>renderBlockedComment

```ts signature
export declare function renderBlockedComment(input: {
  runId: string;
  task: TaskKind;
  reason: string;
  inspectUrl: string;
}): string;
```

Renderiza o corpo de comentário do GitHub que anuncia um Run bloqueado. Inclui o marcador oculto `<!-- software-factory:blocked run=<runId> task=<task> -->`, título, Run, motivo (usa `Run bloqueado` se o motivo for vazio) e URL de inspeção. Retorna o texto Markdown; não lança erros.

**Learn:** [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="parseBlockedComment"></a>parseBlockedComment

```ts signature
export declare function parseBlockedComment(
  body: string,
): { runId: string; task: TaskKind } | null;
```

Lê a primeira linha do corpo de um comentário e extrai `runId` e `task` do marcador `<!-- software-factory:blocked run=... task=... -->`. Exige UUID válido e Task conhecida; retorna `{ runId, task }` ou `null` quando o marcador não existe ou é inválido. Não lança erros.

**Learn:** [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="computeResponseTriggerIdentity"></a>computeResponseTriggerIdentity

```ts signature
export declare function computeResponseTriggerIdentity(input: {
  repository: string | null;
  issueNumber: number | null;
  previousRunId: string;
  response: string;
}): { identity: string; digest: string };
```

Calcula a identidade estável e o digest SHA-256 de uma Resposta humana ligada a um Run bloqueado. O digest cobre `previousRunId` e o texto normalizado da resposta (quebras de linha normalizadas e espaços nas bordas removidos); a identidade é `repositorio#numero:response:digest` quando há Issue válida, ou `run:<previousRunId>:response:<digest>` caso contrário. Retorna `{ identity, digest }`; não lança erros.

**Learn:** [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Linhagem](../learn/context-and-recovery.md#linhagem)

## <a id="GitHubConfigValidation"></a>GitHubConfigValidation

```ts signature
export type GitHubConfigValidation =
  | { ok: true; config: GitHubProjectConfig }
  | { ok: false; error: string };
```

Resultado da validação da configuração do GitHub de um projeto: configuração normalizada ou mensagem de erro.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="validateGitHubProjectConfig"></a>validateGitHubProjectConfig

```ts signature
export declare function validateGitHubProjectConfig(
  raw: unknown,
): GitHubConfigValidation;
```

Valida a configuração `github` de um projeto. Exige objeto com `repository` no formato `owner/repo`, `allowedLabels` e `allowedCommands` como listas de strings não vazias (padrão vazio), `authorizedAuthors` como lista opcional de logins, `taskMapping` como objeto que mapeia cada rótulo e comando permitido para uma Task válida e `publishDecomposition` igual a `none`, `comment` ou `sub-issues` (padrão `none`); rejeita tokens vazios ou duplicados. Retorna `{ ok: true, config }` ou `{ ok: false, error }`; não lança erros.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="parseGitHubProjectConfig"></a>parseGitHubProjectConfig

```ts signature
export declare function parseGitHubProjectConfig(
  raw: unknown,
): GitHubProjectConfig | null;
```

Valida e retorna a configuração `github` normalizada do projeto, ou `null` quando inválida. Delega a validateGitHubProjectConfig; não lança erros.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="GitHubEventType"></a>GitHubEventType

```ts signature
export type GitHubEventType = "label" | "command" | "response";
```

Tipo de evento observado no GitHub: rótulo em Issue (`label`), comando em Issue ou comentário (`command`) ou resposta humana a um Run bloqueado (`response`).

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Resposta humana](../learn/context-and-recovery.md#resposta-humana)

## <a id="GitHubIssueComment"></a>GitHubIssueComment

```ts signature
export interface GitHubIssueComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}
```

Comentário observado em uma Issue do GitHub: identificador, autor, corpo e data de criação.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="GitHubIssue"></a>GitHubIssue

```ts signature
export interface GitHubIssue {
  id: string;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  author: string;
  labels: string[];
  createdAt: string;
  comments?: GitHubIssueComment[];
}
```

Issue do GitHub observada pelo polling: id, número, título, corpo, estado, autor, rótulos, data de criação e comentários opcionais.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="GitHubIssueHistory"></a>GitHubIssueHistory

```ts signature
export interface GitHubIssueHistory {
  /** The latest change of the body and of the title. */
  changes: Array<{ at: string; author: string | null }>;
  /** When each label was last applied. */
  labeledAt: Record<string, string>;
}
```

Última edição do corpo e do título de uma Issue, com o autor, e quando cada rótulo foi aplicado pela última vez. Serve para saber se o texto atual é o que existia quando o comando ou rótulo foi dado.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="GitHubAdapter"></a>GitHubAdapter

```ts signature
export interface GitHubAdapter {
  listIssues(repository: string): Promise<GitHubIssue[]>;
  /**
   * Effective permission of a login on the repository, or null when GitHub
   * cannot confirm it. Without this method no author can be confirmed.
   */
  getAuthorPermission?(input: {
    repository: string;
    login: string;
  }): Promise<GitHubAuthorPermission | null>;
  /**
   * History by Issue id. An Issue that GitHub cannot confirm is left out, and
   * its commands and labels are refused.
   */
  readIssueHistories?(
    issueIds: readonly string[],
  ): Promise<Map<string, GitHubIssueHistory>>;
  /** Whether GitHub reports the Issue as closed because it was completed. */
  isIssueCompleted?(input: {
    repository: string;
    number: number;
  }): Promise<boolean>;
}
```

Contrato mínimo de leitura do GitHub usado pelo polling: listar Issues de um repositório `owner/repo`, confirmar a permissão efetiva de um login e ler o histórico das Issues. `null`, erro ou método ausente significam permissão ou histórico não confirmado, e o comando ou rótulo é recusado.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="GitHubAuthorPermission"></a>GitHubAuthorPermission

```ts signature
export type GitHubAuthorPermission = "admin" | "write" | "read" | "none";
```

Permissão efetiva de um login no repositório, conforme o GitHub. Comandos e respostas humanas exigem `admin` ou `write` quando o projeto não define `authorizedAuthors`.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="DecompositionPublishMode"></a>DecompositionPublishMode

```ts signature
export type DecompositionPublishMode = "none" | "comment" | "sub-issues";
```

Modo de publicação dos recortes da Decomposição no GitHub: `none` não publica, `comment` publica um comentário e `sub-issues` cria sub-Issues vinculadas à Issue de origem.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="GitHubIssueCreateInput"></a>GitHubIssueCreateInput

```ts signature
export interface GitHubIssueCreateInput {
  repository: string;
  title: string;
  body: string;
}
```

Entrada para criar uma Issue no GitHub: repositório, título e corpo.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="GitHubCreatedIssue"></a>GitHubCreatedIssue

```ts signature
export interface GitHubCreatedIssue {
  id: number;
  number: number;
}
```

Referência à Issue criada no GitHub: id numérico e número.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="GitHubPublisher"></a>GitHubPublisher

```ts signature
export interface GitHubPublisher {
  createIssue(input: GitHubIssueCreateInput): Promise<GitHubCreatedIssue>;
  linkSubIssue(input: {
    repository: string;
    parentNumber: number;
    subIssueId: number;
  }): Promise<void>;
  createComment(input: {
    repository: string;
    issueNumber: number;
    body: string;
  }): Promise<{ id: string }>;
}
```

Contrato de escrita no GitHub: criar Issue, vincular sub-Issue à Issue pai e criar comentário em Issue.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="GitHubPullRequest"></a>GitHubPullRequest

```ts signature
export interface GitHubPullRequest {
  number: number;
  url: string;
  state: string;
  draft: boolean;
  headBranch: string;
  baseBranch: string;
}
```

Pull request observado ou criado no GitHub: número, URL, estado, indicador de rascunho, branch de origem e branch base.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="GitHubPullRequestCreateInput"></a>GitHubPullRequestCreateInput

```ts signature
export interface GitHubPullRequestCreateInput {
  repository: string;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: true;
}
```

Entrada para criar um pull request em rascunho: repositório, título, corpo, branches `head` e `base` e `draft: true`.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="GitHubPullRequestUpdateInput"></a>GitHubPullRequestUpdateInput

```ts signature
export interface GitHubPullRequestUpdateInput {
  repository: string;
  number: number;
  title: string;
  body: string;
}
```

Entrada para atualizar título e corpo de um pull request existente: repositório, número, título e corpo.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="GitHubPullRequestLookupInput"></a>GitHubPullRequestLookupInput

```ts signature
export interface GitHubPullRequestLookupInput {
  repository: string;
  head: string;
  base?: string;
}
```

Entrada para localizar um pull request pela branch de origem: repositório, branch `head` e branch `base` opcional.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="GitHubPullRequestAdapter"></a>GitHubPullRequestAdapter

```ts signature
export interface GitHubPullRequestAdapter {
  findPullRequestByHead(
    input: GitHubPullRequestLookupInput,
  ): Promise<GitHubPullRequest | null>;
  createPullRequest(
    input: GitHubPullRequestCreateInput,
  ): Promise<GitHubPullRequest>;
  updatePullRequest(
    input: GitHubPullRequestUpdateInput,
  ): Promise<GitHubPullRequest>;
}
```

Contrato de pull requests do GitHub: localizar por branch de origem, criar em rascunho e atualizar título e corpo.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="GitHubClientAdapter"></a>GitHubClientAdapter

```ts signature
export interface GitHubClientAdapter
  extends GitHubAdapter,
    GitHubPublisher,
    GitHubPullRequestAdapter {
  listIssueComments?(input: {
    repository: string;
    issueNumber: number;
  }): Promise<GitHubIssueComment[]>;
  listPullRequestFeedback?(
    pull: PullRequestRef,
  ): Promise<PullRequestFeedback[]>;
  listPullRequestFiles?(pull: PullRequestRef): Promise<PullRequestFile[]>;
  /** The latest finished executions of a workflow on one branch. */
  readWorkflowSamples?(input: {
    repository: string;
    workflow: string;
    branch: string;
    limit: number;
  }): Promise<CiSample[]>;
}
```

Contrato completo do cliente HTTP do GitHub: estende GitHubAdapter, GitHubPublisher e GitHubPullRequestAdapter e adiciona listagem opcional de comentários de Issue.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Decomposição](../learn/queues-and-maintenance.md#decomposicao), [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="GitHubProjectConfig"></a>GitHubProjectConfig

```ts signature
export interface GitHubProjectConfig {
  repository: string;
  allowedLabels: string[];
  allowedCommands: string[];
  authorizedAuthors: string[];
  taskMapping: Record<string, TaskKind>;
  publishDecomposition: DecompositionPublishMode;
}
```

Configuração validada de `projects.github`: repositório, rótulos e comandos permitidos, logins autorizados a comandar (`authorizedAuthors`; vazio exige permissão de escrita no repositório), mapeamento de cada token para uma Task e modo de publicação da Decomposição.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="GitHubPollProject"></a>GitHubPollProject

```ts signature
export interface GitHubPollProject {
  id: string;
  github: unknown;
}
```

Projeto considerado pelo polling do GitHub: identificador do projeto e configuração `github` bruta a validar.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="AcceptedTriggerInput"></a>AcceptedTriggerInput

```ts signature
export interface AcceptedTriggerInput {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  issueAuthor: string;
  eventType: GitHubEventType;
  labelOrCommand: string;
  task: TaskKind;
  author: string;
  identity: string;
  stateDigest: string;
  /** When the command or label was given. Each one starts a single Run. */
  actedAt: string;
  run: {
    id?: string;
    ticketRef: string;
    prompt: string;
    priority: number;
    requirements: { diskMb: number; memoryMb: number; cpuCores: number };
    modelTier: "economy" | "standard" | "premium";
    classification?: TicketClassification;
  };
}
```

Dados entregues ao intake ao aceitar um Trigger do GitHub: projeto, Issue, tipo de evento, rótulo ou comando, Task, autor, identidade, digest do estado, momento do comando ou rótulo e dados iniciais do Run (referência do ticket, prompt, prioridade, requisitos, tier e classificação opcional).

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="IgnoredTriggerInput"></a>IgnoredTriggerInput

```ts signature
export interface IgnoredTriggerInput {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  issueAuthor: string;
  eventType: GitHubEventType;
  labelOrCommand: string;
  author: string;
  identity: string;
  reason: string;
}
```

Dados registrados quando um Trigger do GitHub é ignorado: projeto, Issue, evento, rótulo ou comando, autor, identidade e motivo.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="TriggerAcceptance"></a>TriggerAcceptance

```ts signature
export interface TriggerAcceptance {
  status: "accepted" | "deduplicated";
  triggerId: string;
  runId: string | null;
}
```

Resultado da aceitação de um Trigger: status `accepted` ou `deduplicated`, identificador do Trigger e Run associado (ou `null`).

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="HumanResponseInput"></a>HumanResponseInput

```ts signature
export interface HumanResponseInput {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  issueAuthor: string;
  previousRunId: string;
  response: string;
  author: string;
  identity: string;
  stateDigest: string;
}
```

Dados entregues ao intake para aceitar uma Resposta humana vinda de comentário em Issue do GitHub: projeto, Issue, Run anterior, texto da resposta, autor, identidade e digest do estado.

**Learn:** [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="HumanResponseAcceptance"></a>HumanResponseAcceptance

```ts signature
export type HumanResponseAcceptance =
  | TriggerAcceptance
  | { status: "ignored"; reason: string };
```

Resultado da aceitação de uma Resposta humana pelo intake do GitHub: `accepted` ou `deduplicated` com identificador do Trigger e Run (`TriggerAcceptance`), ou `ignored` com motivo.

**Learn:** [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="GitHubIntake"></a>GitHubIntake

```ts signature
export interface GitHubIntake {
  acceptTrigger(input: AcceptedTriggerInput): Promise<TriggerAcceptance>;
  recordIgnored(input: IgnoredTriggerInput): Promise<void>;
  acceptResponse(input: HumanResponseInput): Promise<HumanResponseAcceptance>;
  /** Learns the open Issues of a repository before any Trigger is accepted. */
  observeIssues?(input: {
    projectId: string;
    repository: string;
    issues: readonly GitHubIssue[];
  }): Promise<void>;
}
```

Contrato de intake do GitHub consumido pelo polling: aceitar Trigger, registrar Trigger ignorado e aceitar Resposta humana.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Resposta humana](../learn/context-and-recovery.md#resposta-humana)

## <a id="PollOutcome"></a>PollOutcome

```ts signature
export interface PollOutcome {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  eventType: GitHubEventType;
  labelOrCommand: string;
  author: string;
  identity: string;
  task: TaskKind | null;
  outcome: "accepted" | "deduplicated" | "ignored";
  reason?: string;
  triggerId?: string;
  runId?: string | null;
}
```

Resultado de um evento observado no polling do GitHub: projeto, Issue, evento, rótulo ou comando, autor, identidade, Task, desfecho (`accepted`, `deduplicated` ou `ignored`), motivo, Trigger e Run associados.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="PollResult"></a>PollResult

```ts signature
export interface PollResult {
  accepted: number;
  deduplicated: number;
  ignored: number;
  outcomes: PollOutcome[];
}
```

Resumo de uma execução de polling do GitHub: contagens de aceitos, deduplicados e ignorados e lista de desfechos.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="DecompositionPublishSlice"></a>DecompositionPublishSlice

```ts signature
export interface DecompositionPublishSlice extends DecompositionSlice {
  githubIssueNumber?: number | null;
  githubIssueId?: string | null;
  githubLinkedAt?: string | null;
}
```

Recorte da Decomposição com o estado opcional do vínculo com a sub-Issue do GitHub: número, id e instante do vínculo.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionPublishInput"></a>DecompositionPublishInput

```ts signature
export interface DecompositionPublishInput {
  mode: DecompositionPublishMode;
  publisher: GitHubPublisher;
  repository: string;
  issueNumber: number;
  runId: string;
  slices: DecompositionPublishSlice[];
  onIssueCreated?: (
    sliceKey: string,
    issue: GitHubCreatedIssue,
  ) => Promise<void>;
  onSubIssueLinked?: (sliceKey: string) => Promise<void>;
}
```

Dados para publicar os recortes no GitHub: modo, publisher, repositório, número da Issue de origem, Run, recortes e callbacks opcionais após criar Issue e após vincular sub-Issue.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionPublishResult"></a>DecompositionPublishResult

```ts signature
export interface DecompositionPublishResult {
  mode: DecompositionPublishMode;
  status: "skipped" | "published";
  commentId?: string;
  subIssues?: Array<{ key: string; issueNumber: number; issueId: string }>;
}
```

Resultado da publicação da Decomposição: modo, status `skipped` ou `published`, id do comentário no modo `comment` e lista de sub-Issues no modo `sub-issues`.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="renderDecompositionComment"></a>renderDecompositionComment

```ts signature
export declare function renderDecompositionComment(input: {
  repository: string;
  issueNumber: number;
  runId: string;
  slices: DecompositionSlice[];
}): string;
```

Monta o comentário Markdown da Decomposição para a Issue de origem, com marcador oculto, recortes, descrição citada, dependências e critérios de prontidão. Retorna o texto; não lança erros.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="renderSliceIssue"></a>renderSliceIssue

```ts signature
export declare function renderSliceIssue(input: {
  repository: string;
  parentNumber: number;
  runId: string;
  slice: DecompositionSlice;
  slices: DecompositionSlice[];
}): { title: string; body: string };
```

Monta título no formato `[key] título` e corpo Markdown de uma sub-Issue de recorte, com marcador oculto, referência à Issue pai, descrição citada, dependências com títulos conhecidos e critérios de prontidão. Retorna `{ title, body }`; não lança erros.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="publishDecomposition"></a>publishDecomposition

```ts signature
export declare function publishDecomposition(
  input: DecompositionPublishInput,
): Promise<DecompositionPublishResult>;
```

Publica os recortes de uma Decomposição no GitHub conforme `mode`. Em `none` retorna `skipped`; em `comment` cria um comentário e retorna `commentId`; em `sub-issues` cria Issues ainda sem vínculo, chama `onIssueCreated`, vincula cada sub-Issue à Issue pai quando ainda não vinculada, chama `onSubIssueLinked` e retorna a lista de sub-Issues. Reaproveita `githubIssueNumber`, `githubIssueId` e `githubLinkedAt` para retomar publicação parcial sem duplicar. Lança `Error` quando o id de Issue de um recorte não é inteiro seguro; erros do publisher propagam.

**Learn:** [Decomposição](../learn/queues-and-maintenance.md#decomposicao)

## <a id="DraftPullRequestRenderInput"></a>DraftPullRequestRenderInput

```ts signature
export interface DraftPullRequestRenderInput {
  runId: string;
  task: TaskKind;
  ticketRef: string;
  repository: string;
  issue?: {
    repository?: string | null;
    number?: number | null;
  } | null;
  baseBranch: string;
  branch: string;
  baseSha: string;
  commitSha: string;
  delivery: CodeDeliveryContract;
  report: string;
  orchestratorUrl: string;
  rework?: {
    reviewRunId: string;
    sourceRunId: string;
    attempt: number;
    maxAttempts: number;
    findingsCount?: number;
  } | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Dados para renderizar um pull request em rascunho: Run, Task, ticket, repositório, Issue opcional, branches base e de origem, SHAs de base e commit, Contrato de entrega de código, relatório, URL do Orchestrator, dados opcionais de Rework e segredos conhecidos.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo), [Contrato de entrega de código](../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="RenderedDraftPullRequest"></a>RenderedDraftPullRequest

```ts signature
export interface RenderedDraftPullRequest {
  title: string;
  body: string;
  marker: string;
}
```

Pull request em rascunho renderizado: título, corpo em Markdown e marcador oculto com Run, commit e checksum de vínculo.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="renderDraftPullRequest"></a>renderDraftPullRequest

```ts signature
export declare function renderDraftPullRequest(
  input: DraftPullRequestRenderInput,
): RenderedDraftPullRequest;
```

Renderiza título `[sf] <task>: <ticketRef> (<8 primeiros caracteres do runId>)` e corpo Markdown com resumo limitado a 4000 caracteres, dados do commit, Rework quando houver, verificações do Contrato de entrega de código, diferencial em bloco `diff`, evidências com links e inspeção do Run. Inclui o marcador oculto `software-factory:draft-pr` com Run, commit e checksum de vínculo, e redige segredos conhecidos em título e corpo. Retorna `{ title, body, marker }`; não lança erros.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo), [Contrato de entrega de código](../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="createGitHubHttpAdapter"></a>createGitHubHttpAdapter

```ts signature
export declare function createGitHubHttpAdapter(options: {
  baseUrl?: string;
  token?: string;
  fetch?: typeof fetch;
}): GitHubClientAdapter;
```

Cria um cliente HTTP do GitHub com `baseUrl` (padrão `https://api.github.com`), `token` opcional enviado como Bearer e `fetch` customizado opcional. Implementa GitHubClientAdapter: lista Issues abertas com paginação de até 10 páginas de 100 excluindo pull requests, cria Issue, vincula sub-Issue, cria e lista comentários, localiza pull request pela branch head, cria pull request em rascunho e atualiza título e corpo. Lança `Error` para repositório inválido, falha de rede, HTTP ou JSON inválido, head, branches ou número inválidos e resposta de Issue, pull request ou comentário inválida.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Decomposição](../learn/queues-and-maintenance.md#decomposicao), [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="FACTORY_COMMENT_MARKER"></a>FACTORY_COMMENT_MARKER

```ts signature
export declare const FACTORY_COMMENT_MARKER: "<!-- software-factory:";
```

Prefixo dos comentários gerados pela própria IntraCode no GitHub. É usado para ignorar comentários da IntraCode ao coletar comandos e Respostas humanas.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="computeTriggerIdentity"></a>computeTriggerIdentity

```ts signature
export declare function computeTriggerIdentity(input: {
  repository: string;
  issue: GitHubIssue;
  eventType: GitHubEventType;
  labelOrCommand: string;
}): { identity: string; digest: string };
```

Calcula a identidade estável e o digest SHA-256 de um Trigger do GitHub. O digest usa JSON canônico de repositório, fatos da Issue (id, número, título, corpo, estado, autor e rótulos ordenados) e evento (tipo e rótulo ou comando); a identidade é `repositorio#numero:evento:digest`. Retorna `{ identity, digest }`; não lança erros.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="pollGitHub"></a>pollGitHub

```ts signature
export declare function pollGitHub(input: {
  projects: GitHubPollProject[];
  adapter: GitHubAdapter;
  intake: GitHubIntake;
}): Promise<PollResult>;
```

Executa um ciclo de polling do GitHub sobre os projetos informados. Para cada projeto com configuração válida, lista Issues e coleta candidatos a Trigger por rótulo, comando em corpo ou comentário e Resposta humana em comentário posterior a um comentário de Run bloqueado da IntraCode. Calcula identidade, classifica a Issue com classifyTicket, ignora eventos inválidos (Issue fechada, token não permitido, sem mapeamento de Task) via `recordIgnored`, aceita Triggers via `acceptTrigger` e Respostas via `acceptResponse`; retorna contagens e desfechos em `PollResult`. Erros do adapter ou do intake propagam.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github), [Resposta humana](../learn/context-and-recovery.md#resposta-humana)

## <a id="ReviewCommentCheck"></a>ReviewCommentCheck

```ts signature
export interface ReviewCommentCheck {
  name: string;
  command?: string;
  source?: string;
  status: string;
  exitCode?: number | null;
  timedOut?: boolean;
  outputChecksum?: string;
  durationMs?: number;
}
```

Verificação determinística incluída no comentário de Revisão automatizada: nome, comando, origem, status, código de saída, timeout, checksum da saída e duração.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Contrato de revisão](../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewCommentFinding"></a>ReviewCommentFinding

```ts signature
export interface ReviewCommentFinding {
  severity: string;
  file: string;
  line?: number | null;
  description: string;
  evidence: string;
}
```

Achado estruturado da Revisão automatizada: severidade, arquivo, linha opcional, descrição e evidência.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Rework](../learn/delivery.md#rework)

## <a id="ReviewCommentEvidence"></a>ReviewCommentEvidence

```ts signature
export interface ReviewCommentEvidence {
  kind: string;
  checksum: string;
  bytes?: number;
}
```

Evidência referenciada no comentário de revisão: tipo, checksum e tamanho opcional em bytes.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Contrato de revisão](../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewCommentIdentity"></a>ReviewCommentIdentity

```ts signature
export interface ReviewCommentIdentity {
  runId?: string;
  runnerId?: string;
  role?: string;
  harness?: string;
  agent?: string;
}
```

Identidade do revisor no comentário de revisão: Run, Runner, papel, Harness e agente, todos opcionais.

**Learn:** [Identidade de revisão](../learn/delivery.md#identidade-de-revisao), [Revisão automatizada](../learn/delivery.md#revisao-automatizada)

## <a id="ReviewCommentRenderInput"></a>ReviewCommentRenderInput

```ts signature
export interface ReviewCommentRenderInput {
  reviewRunId: string;
  sourceRunId: string;
  status: string;
  verdict: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  reviewer: ReviewCommentIdentity | null;
  checks: readonly ReviewCommentCheck[];
  findings: readonly ReviewCommentFinding[];
  evidence: readonly ReviewCommentEvidence[];
  orchestratorUrl: string;
  rework?: {
    attempt: number;
    maxAttempts: number;
    reworkRunId?: string | null;
    commitSha?: string | null;
  } | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Dados para renderizar o comentário de Revisão automatizada: Runs de origem e de revisão, status, veredito, base, commit avaliado, checksum do diferencial, revisor, verificações, achados, evidências, URL do Orchestrator, dados opcionais de Rework e segredos conhecidos.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Contrato de revisão](../learn/delivery.md#contrato-de-revisao)

## <a id="renderReviewComment"></a>renderReviewComment

```ts signature
export declare function renderReviewComment(
  input: ReviewCommentRenderInput,
): string;
```

Renderiza o comentário Markdown da Revisão automatizada com marcador oculto `software-factory:review` (Run de revisão, Run de origem e commit avaliado), veredito, status, base, diff checksum, Rework quando presente, revisor, verificações determinísticas, achados, evidências e link de inspeção. Redige segredos conhecidos. Retorna o texto; não lança erros.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Contrato de revisão](../learn/delivery.md#contrato-de-revisao)

## <a id="parseReviewComment"></a>parseReviewComment

```ts signature
export declare function parseReviewComment(
  body: string,
): { reviewRunId: string; sourceRunId: string; evaluatedCommit: string } | null;
```

Lê a primeira linha de um comentário e extrai `reviewRunId`, `sourceRunId` e `evaluatedCommit` do marcador `software-factory:review`. Exige UUID válido para os Runs e commit SHA de 40 caracteres hexadecimais minúsculos; retorna os dados ou `null` quando o marcador está ausente ou inválido. Não lança erros.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Contrato de revisão](../learn/delivery.md#contrato-de-revisao)

## <a id="parseIssueBlockers"></a>parseIssueBlockers

```ts signature
export declare function parseIssueBlockers(
  repository: string,
  issue: { number: number; body: string },
): WorkRef[];
```

Lê as linhas `Blocked by:` e `Bloqueada por:` de uma Issue. O corpo não é confiável: ele só consegue atrasar a própria Issue.

**Learn:** [Dependência](../learn/queues-and-maintenance.md#dependencia)

## <a id="PullRequestRef"></a>PullRequestRef

```ts signature
export interface PullRequestRef {
  repository: string;
  number: number;
}
```

Repositório e número do PR lido.

**Learn:** [Rework](../learn/delivery.md#rework)

## <a id="PullRequestFeedback"></a>PullRequestFeedback

```ts signature
export interface PullRequestFeedback {
  id: number;
  author: string;
  file: string | null;
  line: number | null;
  body: string;
  url: string;
}
```

Comentário ou revisão de um PR com autor, texto, arquivo e linha. O texto não é confiável.

**Learn:** [Rework](../learn/delivery.md#rework)

## <a id="PullRequestFile"></a>PullRequestFile

```ts signature
export interface PullRequestFile {
  path: string;
  additions: number;
  deletions: number;
  /** Absent for binary and very large files. */
  patch: string | null;
}
```

Arquivo alterado em um PR com contagem de linhas e patch. O patch pode faltar quando o GitHub o omite.

**Learn:** [Rework](../learn/delivery.md#rework)
