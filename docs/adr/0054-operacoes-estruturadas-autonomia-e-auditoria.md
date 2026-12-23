# Operações estruturadas, autonomia por projeto/branch/natureza e auditoria base

O ticket #89 inicia a spec 0.4 definindo o contrato único de operação estruturada no domínio
compartilhado (`@software-factory/core`), o modelo de autonomia por projeto, branch e natureza da
alteração (níveis 0–4) e a camada única de operações do Orchestrator com auditoria sanitizada.
A primeira operação executável é **Criar Trigger**, pela API e pela CLI, atravessando domínio,
persistência, Orchestrator e superfícies. Este ADR complementa os ADRs 0003, 0005, 0022, 0025,
0052 e 0053.

## Contrato de operação estruturada e catálogo

`@software-factory/core` expõe `OPERATION_KINDS`, `OPERATION_CATALOG`,
`OPERATION_DECISIONS`, `OPERATION_SURFACES`, `evaluateOperationPolicy`, `buildOperationAudit`,
`sanitizeOperationValue` e `validateOperationAudit`. Cada operação do catálogo declara
explicitamente `kind`, `label`, `actor` (humano), `input` obrigatório/opcional, `policies`
aplicáveis, `minimumAutonomy`, `changeNature`, `requiresConfirmation`, `irreversible`,
`intendedEffect` e `resultFields`. O catálogo cobre:

| Operação | Autonomia mínima | Natureza | Confirmação |
|---|---|---|---|
| `create-trigger` | 0 (elevada pela Task) | da Task (`read`/`write`) | não |
| `respond-to-blocked` | 1 (elevada pela Task) | da Task | não |
| `approve-decision` | 2 | `control` | não |
| `reject-decision` | 1 | `control` | não |
| `retry-blocked-run` | 0 (elevada pela Task) | da Task | não |
| `cancel-operation` | 1 | `control` | sim |
| `pause-implementations` | 2 | `control` | sim |
| `resume-implementations` | 2 | `control` | sim |
| `authorize-integration` | 3 | `integration` | sim |
| `authorize-publication` | 4 | `publication` | sim |
| `promote-dev-to-main` | 4 (sempre bloqueada) | `integration` | sim |

A entrada é um envelope estruturado `{ kind, actor, input, projectId, branch, confirmation?,
recommendation? }`, onde `actor` identifica o humano e a superfície (`api`, `cli`, `mcp`, `web`).
A avaliação de política é determinística e retorna uma das três decisões:

- `accepted` — todos os checks passam e a operação pode produzir efeito;
- `blocked` — regra de política/autonomia/branch/natureza/entrada/ator/proibição recusou;
- `requires-confirmation` — política permite, mas a operação é irreversível ou altera
  autonomia/integração/publicação e exige confirmação humana estruturada
  (`confirmation: { confirmed: true, by }`).

Os checks são devolvidos separados em `policies` (`actor`, `input`, `autonomy`, `branch`,
`changeNature`, `confirmation` e, quando aplicável, `prohibition`), com motivos e detalhes. O
catálogo é a fonte única para API, CLI, MCP e web; nenhuma superfície pode contornar a avaliação.

## Autonomia por projeto, branch e natureza (níveis 0–4)

A tabela do PRD é aplicada tanto às Tasks quanto às operações:

- nível 0: explorar, decompor, recomendar e operações de leitura (`explore`, `decompose`,
  `retro`);
- nível 1: implementar e abrir PR em rascunho (`implement`, `ratchet`, `rework`);
- nível 2: revisar, corrigir e preparar integração (`automated-review`, `rework`,
  `integration-validation`; aprovar decisão; pausar/retomar);
- nível 3: integrar em branch autorizada (`authorize-integration`);
- nível 4: publicar em ambiente autorizado (`authorize-publication`).

`validateAutonomyPolicy` e `resolveAutonomyLevel` (reexportados por `@software-factory/core`)
modelam a política do projeto:

- `autonomy`: teto padrão do projeto, inteiro 0–4;
- `autonomyByBranch`: tetos opcionais por branch (`dev`, `main`, ...), com nomes normalizados
  (`refs/heads/*`, `refs/remotes/<remote>/*`);
- `autonomyByChangeNature`: tetos opcionais por natureza (`read`, `write`, `integration`,
  `publication`, `control`);
- `allowedBranches`: opcional; padrão do piloto é apenas `dev` (a mensagem histórica
  `local pilot only permits dev` é preservada);
- `allowedChangeNatures`: restringe as naturezas permitidas quando presente.

O nível efetivo é o menor entre o teto do projeto, o override da branch e o override da natureza:
overrides só restringem, nunca concedem mais autoridade que o teto do projeto. A autorização de
Task (`evaluateTaskAuthorization`) passa a usar o mesmo resolvedor, mantendo as cinco verificações
existentes (política/autonomia, branch, natureza, restauração e reservas). `authorize-integration`
exige nível 3 ou superior; `authorize-publication` exige nível 4; `promote-dev-to-main` é sempre
bloqueada (`dev-to-main promotion is never automated; it remains human`).

## Recomendação não autoriza efeito

Quando um classificador ou Modelo de decisão participa, sua saída entra apenas como
`recommendation` (`source`, `choice`, `rationale?`, sanitizada). A avaliação de política ignora a
recomendação para decidir: mesmo uma recomendação `accepted` não vence autonomia insuficiente,
branch proibida, natureza restrita ou falta de confirmação. A auditoria registra `recommendation`
separada de `effectiveChoice` (por exemplo `create-trigger`, `deduplicate-trigger`, `blocked`,
`requires-confirmation`), garantindo a separação do ADR 0003.

## Auditoria persistida e sanitizada

Toda tentativa de operação com projeto conhecido produz um registro `OperationAudit` com os campos
obrigatórios: `id`, `projectId`, `kind`, `actor`, `input`, `decision`, `policies`, `alternatives`,
`recommendation`, `effectiveChoice`, `result`, `cleanup` e `createdAt`. `alternatives` lista as
decisões possíveis (`accepted`, `blocked`, `requires-confirmation`) com a selecionada e o motivo;
`cleanup` registra `{ required, status, actions }`. `validateOperationAudit` verifica os campos e
recusa segredos e raciocínio privado.

A sanitização usa `redactSensitiveText`/`containsSensitiveText` com segredos conhecidos do
ambiente (`FACTORY_GITHUB_TOKEN`) e padrões de credencial, e remove recursivamente chaves de
raciocínio privado (`reasoning`, `privateReasoning`, `chainOfThought`, `analysis`, `thoughts`,
entre outras). O registro é persistido na tabela `operations` (jsonb para ator, entrada,
políticas, alternativas, recomendação, resultado e limpeza) e emite o evento
`operation.recorded`. No Create Trigger aceito, Trigger, Run, eventos (`trigger.accepted`,
`run.created`, `operation.recorded`) e a linha em `operations` são gravados na mesma transação;
deduplicação por identidade atualiza a operação como `deduplicate-trigger` sem duplicar Trigger ou
Run. Operações bloqueadas ou que exigem confirmação também são persistidas, sem qualquer efeito
colateral, com `result.status` igual à decisão.

## Orchestrator, API e CLI

A camada única `apps/orchestrator/src/operations.ts` valida o envelope, aplica os defaults do
projeto (branch, requisitos, tier, identidade estável de Trigger manual), chama
`evaluateOperationPolicy`/`buildOperationAudit` do domínio e executa o efeito via
`store.acceptStructuredTrigger`. A API expõe:

- `POST /api/triggers`: executa `create-trigger`; responde `201` ao criar, `200` ao deduplicar,
  `400` para entrada/ator inválidos, `403` para bloqueio de política, `428` quando exige
  confirmação e `404` para projeto inexistente;
- `GET /api/operations?projectId=&kind=&limit=`: lista auditorias persistidas;
- `GET /api/operations/:id`: detalhe da auditoria.

A CLI usa o mesmo endpoint: `bun run sf -- trigger create --project ID --task TASK --ticket REF
[--prompt TEXT | --prompt-file PATH] [--author NAME] [--reason TEXT] [--identity KEY] ...` e
`bun run sf -- operations [--project ID] [--kind KIND] [--json]`. A CLI também aceita
`--autonomy-by-branch`, `--autonomy-by-change-nature`, `--allowed-branches` e
`--allowed-change-natures` em `project add`. Clientes locais permanecem restritos ao
loopback/JSON definido pelo piloto; autenticação e MCP pertencem ao ticket #99.

## Verificação

`bun run check` cobre catálogo e campos declarados, matriz de autonomia por projeto/branch/natureza
e níveis 0–4 em Tasks e operações, decisões `accepted`/`blocked`/`requires-confirmation`, bloqueio
de integração abaixo do nível 3, exigência de nível 4 para publicação, proibição de promoção
`dev`→`main`, recomendação separada da escolha efetiva, campos obrigatórios de auditoria,
sanitização sem segredos nem raciocínio privado, validação de política no cadastro de projeto e a
API de operações/Criar Trigger com fake store. `bun run test:pilot` cobre Criar Trigger por HTTP e
CLI contra PostgreSQL real, Trigger/Run/auditoria persistidos e evento `operation.recorded`,
deduplicação por identidade, operação bloqueada sem efeito colateral e auditada mesmo com
recomendação `accepted`, sanitização de segredo no registro persistido e leitura da auditoria via
`GET /api/operations` e CLI `operations`. O fixture de TTL do piloto usa folga de 2 s por projeto
e 4 s por host para que a expiração continue observável sem flutuação de máquinas mais lentas.

## Limites

O ticket #89 entrega o contrato, o catálogo, a avaliação de política/autonomia e a primeira
operação executável (Criar Trigger). A execução das demais operações (responder a bloqueio,
aprovar/rejeitar/cancelar, repetir, pausar/retomar, integrar e publicar), a central de decisões,
comandos em linguagem natural, Integration validation e MCP pertencem aos tickets #90–#99.
