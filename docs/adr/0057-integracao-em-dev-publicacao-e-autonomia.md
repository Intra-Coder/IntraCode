# Integração autorizada em dev, publicação e limite de autonomia

O ticket #97 entrega a operação estruturada de integração em `dev`: a autorização
é distinta (`authorize-integration`), exige autonomia nível 3 ou superior no
contexto de projeto, branch e natureza da alteração, exige confirmação humana
estruturada e prova `validation` atual para o commit aprovado contra a base
atual, executa o merge em workspace isolado fora do checkout principal e
persiste a transição para **Entrega integrada**. A promoção de `dev` para `main`
é sempre recusada pela IntraCode e permanece humana. Este ADR complementa os ADRs
0002, 0003, 0005, 0025, 0026, 0029, 0050, 0052, 0054, 0055 e 0056.

## Operação estruturada `authorize-integration`

O catálogo de `@software-factory/core` já declarava a operação; o Orchestrator
passa a executá-la pela camada única de operações, com:

- ator humano identificado (`actor: { id, surface }`, superfícies `api`, `cli`,
  `mcp` e `web`), entrada estruturada obrigatória `runId` e opcionais `reason` e
  `branch`, políticas `actor`, `input`, `autonomy`, `branch`, `changeNature`,
  `confirmation`, `evidence` e `prohibition` quando aplicável, alternativas
  `accepted`/`blocked`/`requires-confirmation`, recomendação opcional separada
  da escolha efetiva, resultado e limpeza;
- autonomia mínima 3 na natureza `integration`, com resolução efetiva pelo
  projeto, override da branch e override da natureza (`integration`), de modo
  que overrides só restringem o teto do projeto;
- confirmação humana estruturada (`confirmation: { confirmed: true, by }`):
  sem confirmação a operação fica `requires-confirmation` (HTTP 428, pendente na
  central) e nenhum efeito é executado;
- evidência de Integration validation atual: o gate `integration` exige provas
  `delivery`, `verification` e `validation` atuais para o commit aprovado contra
  a base observada, com validação `valid` vinculada a `baseRef`, `baseCommit` e
  `evaluatedCommit`. Evidência ausente, obsoleta, de outro commit/base, conflito
  ou falha torna a política `blocked` (HTTP 409) com `requiredAction`
  (`new-execution` ou `rework`) e auditoria com o check `evidence` reprovado.

A operação pode ser chamada por `POST /api/runs/:id/integration` (e lida por
`GET /api/runs/:id/integration`), pelo envelope genérico `POST /api/operations`
(ou `POST /api/operations/authorize-integration`) e pela CLI
`run integrate RUN_ID --author NOME --reason TEXTO --confirm [--branch BRANCH]`.
Toda tentativa com projeto conhecido persiste `operations`:
`decision`, `policies`, `alternatives`, `recommendation`, `effectiveChoice`,
`result` e `cleanup` são sanitizados por `buildOperationAudit` (segredos
redigidos e raciocínio privado removido). O evento `operation.recorded` e os
eventos `integration.granted`, `integration.recorded`, `integration.refused` e
`integration.confirmation_required` carregam somente decisão, identidades,
SHAs, evidências checksumadas e motivos sanitizados. Recomendações de modelo ou
classificador são registradas e nunca autorizam o merge (ADR 0003).

## Níveis inferiores preparam e registram impedimento

Níveis 0, 1 e 2 não integram. Em nível 2 a Task Integration validation continua
preparando a composição; uma tentativa de integração é registrada como operação
`blocked` (`effectiveChoice: "blocked"`, `result.integrated: false`,
`result.prepared: true` quando a evidência está atual), sem tocar no remoto,
sem gravar `run_integrations` e sem emitir `integration.granted`. A autonomia
efetiva, o nível exigido e os checks reprovados ficam na auditoria e na central
de decisões como aprovação bloqueada. O mesmo vale para overrides de branch ou
de natureza que reduzam a autonomia efetiva abaixo de 3.

## Execução isolada e persistência da Entrega integrada

Quando a operação é aceita:

1. O Orchestrator cria um clone temporário `--shared --no-checkout` em diretório
   temporário fora do checkout principal do projeto consumidor, busca a branch
   de destino no remoto configurado e confere que o topo é exatamente o
   `baseCommit` validado; avanço de base não validado recusa a integração.
2. Confere que o commit aprovado está disponível e, se ainda não for ancestral
   da branch, executa merge `--no-ff` com identidade determinística. Conflito ou
   rejeição do remoto recusa a operação com auditoria `blocked`, sem gravar
   integração.
3. Envia a branch de destino ao remoto sem force push, verifica com
   `git ls-remote` que o topo remoto coincide com o commit integrado e sempre
   remove o workspace temporário. O resultado da limpeza
   (`cleanup.required`, `cleanup.status`, `cleanup.actions`) entra na auditoria.
   O checkout principal do projeto consumidor não é alterado e nenhuma worktree
   é criada dentro dele.
4. Na mesma transação grava `run_integrations` (uma linha por Run: `run_id`,
   `project_id`, `branch`, `base_ref`, `base_commit`, `evaluated_commit`,
   `integrated_commit`, `already_integrated`, `validation_run_id`,
   `operation_id`, `actor`, `status: "integrated"`, `cleanup` e `created_at`),
   a auditoria da operação em `operations` com `result.integrated: true`,
   `result.integratedCommit`, `result.validationRunId` e o evento
   `operation.recorded`, além de `integration.granted` e `integration.recorded`.
   Repetição idempotente para o mesmo Run registra
   `effectiveChoice: "deduplicate-integration"` sem duplicar a integração.
5. Atualiza a observação da base do projeto para o novo topo da branch; as
   provas vinculadas à base anterior são invalidadas com
   `proof.invalidated`/`project.base-advanced` conforme o ADR 0029. A Entrega
   integrada permanece persistida mesmo quando as provas ficam obsoletas.

No modelo de aceite, `delivery-integrated` passa a estar em
`ACCEPTANCE_IMPLEMENTED_STATES` e é atingido quando o Run terminou `succeeded`,
a Entrega foi persistida e existe `run_integrations` com status `integrated`
para o commit esperado. A ordem dos estados permanece a do PRD: `delivery-accepted`
continua acima de `delivery-integrated` quando as provas atuais estiverem
aprovadas, e `delivery-published` continua não implementado até o ticket #98
(superseded pelo [ADR 0061](0061-publicacao-em-ambiente-autorizado-e-entrega-publicada.md),
que implementa a publicação e a transição `delivery-published`).
A transição e o registro aparecem em `GET /api/runs/:id`,
`GET /api/runs/:id/proofs`, `GET /api/runs/:id/integration`, `GET /api/runs`,
`GET /api/status`, na central de decisões (`acceptance.states`, `acceptance.runs`
e `approvals`), na CLI (`run show`, `run proofs`, `run integrate`, `decisions`,
`operations`) e no dashboard.

## Promoção `dev`→`main` e publicação

A promoção de `dev` para `main` nunca é automatizada:

- `promote-dev-to-main` é uma operação do catálogo com proibição permanente
  (`dev-to-main promotion is never automated; it remains human`); a avaliação
  retorna `blocked` mesmo com autonomia nível 4, branch permitida e confirmação
  explícita;
- tentativa de integração com `branch: "main"` (ou pelos aliases
  `POST /api/runs/:id/promotion`, `POST /api/projects/:id/promotion`,
  `POST /api/operations` com `kind: "promote-dev-to-main"` e CLI
  `run promote`) registra a operação `promote-dev-to-main` bloqueada, sem tocar
  em `main`, e permanece visível na auditoria e na central;
- a promoção `dev`→`main` continua humana fora da IntraCode, conforme PRD §4/§7/§13.

A publicação em ambiente autorizado é regra distinta da integração e do aceite:
`authorize-publication` exige autonomia nível 4 na natureza `publication`,
confirmação humana estruturada, operação auditável e prova aplicável da entrega;
níveis inferiores são bloqueados, a recomendação não autoriza o efeito e a
transição para **Entrega publicada** nunca é automática. A execução executável
dessa operação e da transição `delivery-published` pertence ao ticket #98; este
ADR fixa o limite de autonomia e as regras que não podem ser contornadas por
nenhuma superfície. Nenhuma publicação em produção ocorre além da operação
autorizada de nível 4.

## Superfícies, confiança e saneamento

API, CLI e a futura superfície MCP/web chamam a mesma camada de operações do
Orchestrator; não há caminho privilegiado. O piloto continua restrito a
clientes locais de loopback com JSON e confiança local; autenticação
multi-usuário, RBAC e MCP pertencem ao ticket #99. Comandos em linguagem
natural pertencem ao ticket #93 e apenas propõem operações estruturadas. Toda
auditoria, evento, registro de integração e resposta da central passa por
`buildOperationAudit`/`sanitizeOperationValue`, sem segredos nem raciocínio
privado.

## Verificação

`bun run check` cobre: estado de aceite `delivery-integrated` no domínio
(incluindo commit divergente e Entrega ainda não integrada), check `evidence` em
`evaluateOperationPolicy`, operação estruturada com confirmação (428), auditoria
completa e sanitizada, integração autorizada em nível 3 com merge real em
repositório/remoto temporários, recusa em nível 2 e por overrides de
branch/natureza sem efeito colateral, recusa de validação ausente/obsoleta/
conflitante, recusa permanente de promoção `dev`→`main` mesmo em nível 4,
persistência e exposição de Entrega integrada em API, listagem, status,
central/dashboard e formatação da CLI. `bun run test:pilot` cobre: candidato
aprovado com validação atual, tentativa em nível 2 recusada por API e CLI,
confirmação pendente visível na central, integração autorizada em nível 3
mesclando o commit aprovado em `dev` no remoto dedicado, linha em
`run_integrations`, auditoria/eventos em PostgreSQL sem segredos, transição para
Entrega integrada em API/CLI/central, invalidação de provas pela nova base,
`main` intocada, recusa de promoção `dev`→`main` por API e CLI e checkout do
projeto consumidor inalterado.

## Limites

A execução de publicação e a transição para Entrega publicada ficaram para o
ticket #98 e foram entregues conforme o
[ADR 0061](0061-publicacao-em-ambiente-autorizado-e-entrega-publicada.md);
comandos em linguagem natural para #93; MCP e autenticação
multi-usuário/RBAC para #99. A integração continua restrita às branches
permitidas pela política do projeto (por padrão `dev`) e nunca promove `main`.
