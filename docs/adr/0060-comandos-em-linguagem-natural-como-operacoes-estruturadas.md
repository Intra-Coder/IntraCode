# Comandos em linguagem natural como operações estruturadas propostas

O ticket #93 da spec 0.4 entrega a interpretação de comandos humanos em linguagem natural como
operações estruturadas propostas, validadas pela política e autonomia antes de qualquer efeito,
auditadas sem segredos nem raciocínio privado e disponíveis pela central, API e CLI. Este ADR
complementa os ADRs 0003 (autoridade), 0005 (piloto seguro), 0054 (operações estruturadas,
autonomia e auditoria), 0056 (central de decisões), 0058 (decisões humanas) e 0059 (pausa e
retomada explícitas).

## Interpretador determinístico no domínio

`@software-factory/core` expõe `interpretNaturalLanguageCommand(raw, { knownSecrets? })`. A função
é pura e determinística, não executa efeitos, não consulta rede nem modelo generativo e devolve:

```ts
interface NaturalLanguageCommandInterpretation {
  command: string; // texto sanitizado
  kind: OperationKind | null;
  input: Record<string, unknown>;
  branch: string | null;
  recognized: boolean;
  reasons: string[];
}
```

O interpretador cobre todo o catálogo de `OPERATION_KINDS`: criar Trigger, responder a bloqueio,
aprovar/rejeitar decisão, repetir Run bloqueado, cancelar operação, pausar/retomar implementações,
autorizar integração, autorizar publicação e promover `dev` para `main`. Regras determinísticas
reconhecem comandos em português e inglês, extraem os campos estruturados (motivo, `runId`,
`decisionId`, `operationId`, `environment`, `branch`, `task`, `ticketRef`, `prompt` e conteúdo
estruturado JSON) e preservam a separação entre texto livre e campos estruturados. Comandos fora
do catálogo retornam `recognized: false` com motivo, sem operação proposta.

O texto do comando e os campos extraídos passam por `sanitizeOperationValue`/`redactSensitiveText`
com os segredos conhecidos (`FACTORY_GITHUB_TOKEN` e padrões de credencial). Trechos JSON
embutidos no comando são parseados, sanitizados e reserializados para remover chaves de raciocínio
privado (`reasoning`, `analysis`, `thoughts`, entre outras). O interpretador nunca produz
`recommendation`, `effectiveChoice` ou decisão de política: essas responsabilidades continuam na
camada única de operações.

## Política, confirmação e recomendação

A execução vive em `apps/orchestrator/src/operations.ts` (`executeNaturalLanguageCommandOperation`).
Ela interpreta o comando e monta um envelope estruturado com `kind`, `input` (campos extraídos
mais `input.command` sanitizado), ator, branch, `confirmation`, `recommendation`, `changeNature` e
`projectId`, delegando à mesma `executeOperation` usada por API, central e CLI. Assim:

- a política e a autonomia por projeto, branch e natureza são avaliadas antes de qualquer efeito;
- comandos que violam política/autonomia são registrados com `decision: "blocked"`, `reasons`,
  `policies`, `alternatives`, `recommendation`, `effectiveChoice: "blocked"` e `result.status:
  "blocked"`, sem Trigger, Run, regime, pausa ou qualquer outro efeito colateral;
- operações irreversíveis ou que alteram autonomia, integração ou publicação (`pause-implementations`,
  `resume-implementations`, `cancel-operation`, `authorize-integration`,
  `authorize-publication`, `promote-dev-to-main`) exigem confirmação humana estruturada
  (`confirmation: { confirmed: true, by }`); sem ela retornam `428` e deixam a proposta pendente
  auditada (`decision: "requires-confirmation"`), sem efeito;
- recomendações de classificador ou Modelo de decisão entram apenas em `recommendation`, são
  sanitizadas e persistidas separadas de `effectiveChoice`; uma recomendação `accepted` não vence
  autonomia insuficiente, branch proibida, natureza restrita ou falta de confirmação, e uma
  recomendação `rejected` não altera uma operação aceita pela política;
- comando não reconhecido ou sem texto retorna `400` sem operação; projeto inexistente retorna
  `404`; operações aceitas executam somente pelos handlers já existentes. Integração e publicação
  passam pelos handlers reais (`executeSpecial`/`executeOperation`, entregues pelos tickets
  #97/#98) depois da política e da confirmação, sem `501`; promoção `dev`→`main` chega ao
  handler de recusa permanente e à auditoria correspondente.

Propostas pendentes aparecem na central de decisões como `operation-confirmation` e podem ser
rejeitadas ou canceladas pelas operações humanas do ADR 0058, inclusive por comando em linguagem
natural (`approve-decision`, `reject-decision`, `cancel-operation`). Rejeição e cancelamento
registram motivo na auditoria e mantêm a proposta alvo intacta como `requires-confirmation`;
aprovação executa o alvo pela mesma camada com confirmação estruturada do ator e só registra a
resolução `approved` quando o efeito é de fato aceito.

## Central, API, CLI e auditoria

As três superfícies usam o mesmo contrato de interpretação e operação:

- `POST /api/commands` recebe `{ projectId, command, actor?, branch?, confirmation?,
  recommendation? }` e responde com `recognized`, `command`, `proposal` (`kind`, `input`, `branch`)
  e o envelope de execução da operação (`operation`, `decision`, `reasons`, efeitos do handler);
- `POST /api/decisions-center/actions` (alias `POST /api/decisions/actions`) aceita o mesmo
  envelope de comando com superfície padrão `web`, além das ações estruturadas já existentes;
- o dashboard ganha um formulário de comando em linguagem natural que envia o mesmo corpo para
  `POST /api/commands` com `actor.surface: "web"` e deixa propostas pendentes visíveis na central;
- `bun run sf -- command "TEXTO" --project ID [--author NAME] [--branch BRANCH]
  [--confirmed-by NAME | --confirm] [--recommendation JSON] [--json]` envia o mesmo envelope com
  `actor.surface: "cli"`.

Toda tentativa reconhecida com projeto conhecido é persistida em `operations` e emite
`operation.recorded` na mesma transação do handler (ou com `recordOperation` para tentativas
bloqueadas/pendentes), com entrada (`input.command` e campos extraídos), ator, políticas,
alternativas, recomendação, escolha efetiva, resultado e limpeza, sem segredos nem raciocínio
privado. Nenhuma tabela nova é criada; a trilha continua em `GET /api/operations` e na CLI
`operations`.

## Verificação

`bun run check` cobre: o interpretador determinístico no domínio (pausa/retomada, integração,
publicação, promoção, Run/decisão/operação, resposta estruturada, criar Trigger, recusa de texto
livre como conteúdo estruturado, comando vazio/não reconhecido, sanitização de segredo e remoção
de raciocínio privado); a API hermética (`POST /api/commands` e
`POST /api/decisions-center/actions`) com proposta auditada, confirmação obrigatória sem efeito,
bloqueio por autonomia mesmo com recomendação aceita, escolha efetiva separada de recomendação,
rejeição/cancelamento de proposta sem alterar estado, execução aceita com linhagem retry e
auditoria sanitizada; e o formulário do dashboard.

`bun run test:pilot` cobre contra PostgreSQL real: comando não reconhecido sem efeito nem segredo;
comando de criar Trigger aceito criando Trigger/Run e auditoria sanitizada; comando de pausa sem
confirmação deixando proposta pendente na central sem alterar política/regime; rejeição da
proposta por comando CLI mantendo o alvo `requires-confirmation` e o estado operacional; pausa
confirmada pela ação da central com recomendação separada e auditoria/evento persistidos; retomada
por comando CLI com confirmação; comando de integração bloqueado por autonomia nível 2 mesmo com
confirmação e recomendação `accepted`, sem efeito; promoção `dev`→`main` sempre bloqueada;
paridade da lista de operações entre API e CLI; ausência de segredos e raciocínio privado em
`operations` e `events`.

## Limites

O interpretador é intencionalmente determinístico e baseado em regras; texto fora dos padrões
reconhecidos retorna `400` sem efeito. A recomendação de modelo/classificador não é gerada pelo
interpretador: quando um adapter de Modelo de decisão (spec 0.3) participa, sua saída entra no
campo `recommendation` do envelope. A execução de integração em `dev` e de publicação em ambiente
autorizado foi entregue pelos tickets #97/#98 (ADRs 0057 e 0061) e é chamada pelos mesmos
handlers estruturados; promoção `dev`→`main` chega à recusa permanente auditada. MCP e evolução
de autenticação foram entregues pelo ticket #99 (ADR 0062).
