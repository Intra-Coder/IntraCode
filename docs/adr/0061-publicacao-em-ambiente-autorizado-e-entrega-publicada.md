# Publicação em ambiente autorizado e transição para Entrega publicada

O ticket #98 completa a spec 0.4 executando a operação estruturada
`authorize-publication` e a transição persistida para **Entrega publicada**.
A publicação é distinta do aceite (`delivery-accepted`) e da integração
(`delivery-integrated`): exige autonomia efetiva nível 4 na natureza
`publication`, ambiente autorizado pela política do projeto, confirmação
humana estruturada, prova aplicável da entrega aceita e auditoria sanitizada.
Este ADR complementa os ADRs 0002, 0003, 0005, 0029, 0052, 0054, 0056, 0057,
0058, 0059 e 0060.

## Catálogo, política e ambiente autorizado

O catálogo de `@software-factory/core` já declarava `authorize-publication`;
a avaliação de política passa a incluir o check `environment`, além de
`actor`, `input`, `autonomy`, `branch`, `changeNature`, `confirmation` e
`evidence`. A entrada obrigatória continua `runId` e `environment` (opcional
`reason`).

A política do projeto aceita `allowedEnvironments` (array não vazio de
strings), validado no cadastro de projeto. Quando ausente, apenas `staging`
é autorizado por padrão, preservando o piloto seguro; `["*"]` libera
qualquer ambiente, e a lista explícita libera apenas os nomes informados.
Ambiente fora da lista produz `decision: "blocked"` com motivo
`environment not authorized: <ambiente>`, check `environment` reprovado e
auditoria persistida. A autonomia efetiva é resolvida por projeto, branch e
natureza `publication`, com overrides apenas restringindo o teto; nível
inferior a 4 é bloqueado com `insufficient autonomy: requires level 4, ...`.
Recomendações de modelo ou classificador são registradas separadas da escolha
efetiva e nunca autorizam a publicação.

## Prova aplicável e efeito persistido

A operação só é aceita quando o Run terminou `succeeded` e a entrega aceita
possui provas atuais `delivery`, `verification` e Revisão independente
aprovada sobre o commit esperado, com base observada. Prova ausente,
obsoleta, revisão não aprovada ou base não observada bloqueiam com HTTP 409,
`requiredAction` (`new-execution` ou `rework`) e auditoria `blocked`, sem
registro de publicação. Sem confirmação humana estruturada a operação fica
`requires-confirmation` (HTTP 428) e aparece como decisão pendente na central,
sem efeito.

Quando aceita, o Orchestrator persiste na mesma transação:

- uma linha em `run_environment_publications` (uma por Run), com
  `environment`, `base_ref`/`base_commit`, `evaluated_commit`,
  `operation_id`, ator, `status: "published"`, `proof_ids` das provas
  aplicáveis, `evidence` checksumada agregada, `cleanup` e `created_at`;
- a auditoria completa em `operations` e o evento `operation.recorded`, com
  entrada, ator, políticas, alternativas, recomendação, escolha efetiva,
  resultado e limpeza sanitizados;
- os eventos `publication.granted` e `publication.recorded` com estado
  `delivery-published`, ambiente, commit, provas e auditoria sem segredos nem
  raciocínio privado; tentativas bloqueadas ou pendentes emitem
  `publication.refused` ou `publication.confirmation_required`.

Repetir a publicação aceita para o mesmo Run e ambiente é idempotente: grava
auditoria com `effectiveChoice: "deduplicate-publication"` e não duplica o
registro persistido. A publicação não cria workspace descartável; o cleanup é
auditado como `not-required`.

No modelo de aceite, `delivery-published` entra em
`ACCEPTANCE_IMPLEMENTED_STATES`. `evaluateAcceptanceState` recebe os fatos
persistidos de publicação (`environmentPublication`) e só atinge o estado
quando há registro `published` para o commit esperado; registro ausente ou de
outro commit mantém os estados anteriores e os motivos
`publication-missing`/`publication-commit-mismatch`. O aceite em si
(`allowed` e `delivery-accepted`) permanece separado: publicar não altera as
provas de aceite e aceitar não publica.

## Superfícies

API, central, CLI e comandos em linguagem natural chamam a mesma camada de
operações (`executeEnvironmentPublicationOperation`, acionada por
`executeOperation` e pelas rotas dedicadas):

- `POST /api/runs/:id/environment-publication` e
  `GET /api/runs/:id/environment-publication` executam/leem a operação e a
  transição; `POST /api/operations` com `kind: "authorize-publication"` e
  `POST /api/operations/authorize-publication` são aliases do mesmo contrato;
- `GET /api/runs/:id`, `GET /api/runs`, `GET /api/status`,
  `GET /api/runs/:id/proofs` e `GET /api/decisions-center` expõem
  `environmentPublicationRecord` e o estado de aceite atualizado, com a
  operação em `approvals`/`operations`;
- a CLI adiciona `run publish RUN_ID --environment ENV --author NOME
  --reason TEXTO --confirm [--recommendation JSON] [--json]`; `run show`,
  `run proofs`, `decisions` e `operations` exibem estado, publicação e
  auditoria; `project add` aceita `--allowed-environments staging,production`;
- o dashboard renderiza o ambiente e o commit publicados na célula de aceite
  e a operação na tabela de aprovações.

Todas as respostas, auditorias e eventos passam por sanitização
(`buildOperationAudit`/`sanitizeOperationValue`, com `FACTORY_GITHUB_TOKEN`
como segredo conhecido), removendo raciocínio privado. Nenhuma publicação em
produção ocorre além da operação autorizada de nível 4 com ambiente
explicitamente permitido.

## Verificação

`bun run check` cobre: validação de `allowedEnvironments`, autorização de
`authorize-publication` em nível 4 com ambiente padrão `staging`, lista
explícita e recusa de ambiente não autorizado com auditoria sanitizada;
`delivery-published` no domínio (transição, commit divergente, registro
ausente); API hermética com recusa abaixo do nível 4, ambiente não autorizado,
confirmação obrigatória, prova ausente/obsoleta, publicação aceita com
auditoria completa e sanitizada, deduplicação, leitura em detalhe/lista/status/
provas/central, paridade do comando em linguagem natural e renderização/
formatação de CLI e dashboard.

`bun run test:pilot` cobre contra PostgreSQL real, Runner e superfícies:
recusa em nível 3 por API e CLI com auditoria persistida e sem segredos;
confirmação pendente visível na central; recusa auditada de ambiente não
autorizado; publicação autorizada em nível 4 via CLI no ambiente `staging`,
linha persistida em `run_environment_publications` com provas checksumadas,
auditoria/eventos sanitizados em `operations`/`events`, estado
`delivery-published` em API/CLI/central/dashboard, repetição idempotente e
checkout do projeto consumidor inalterado.

## Limites

A operação registra a transição autorizada e a prova persistida; integração
com sistemas de deploy externos permanece fora do escopo deste piloto. A
promoção `dev`→`main` continua sempre recusada pela IntraCode (ADR 0057). MCP e
evolução de autenticação multi-usuário/RBAC pertencem ao ticket #99.
