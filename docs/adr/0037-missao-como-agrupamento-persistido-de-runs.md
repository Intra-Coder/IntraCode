# Missão como agrupamento persistido de Runs

Uma **Missão** reúne Runs que contribuem para o mesmo resultado sob limites
comuns de escopo e orçamento. O ticket #76 exige persistir essa identidade e
seu escopo no Orchestrator, criar/listar/inspecionar Missões por API/CLI,
vincular Runs opcionalmente na criação e no Retry e recusar vínculos a Missões
inexistentes, sem mudar o comportamento de Runs sem Missão. Este ADR registra
a decisão, sujeita aos ADRs 0002, 0003 e 0005; orçamento (#78) e custo
(#82/#47) reutilizam este vínculo.

## Persistência

A tabela `missions` guarda a identidade estável definida pelo operador (ou
gerada quando omitida), o projeto proprietário, o nome e `scope` como objeto
JSON limitado a 16 KiB:

```json
{
  "id": "mission-76",
  "projectId": "exemplo",
  "name": "Missão 76",
  "scope": { "ticketRef": "Intra-Coder/IntraCode#76", "objective": "agrupar Runs" },
  "createdAt": "2026-12-18T15:00:00.000Z"
}
```

`validateMissionInput` (`@software-factory/core`) normaliza identidade, nome e
escopo, recusa campos ausentes, identificador inválido, escopo que não seja
objeto/serializável ou acima do limite, e valores que contenham segredos
conhecidos ou padrões sensíveis, sem devolver o valor recusado na mensagem de
erro. A criação é imutável: duplicar a identidade retorna conflito.

`runs.mission_id` é uma coluna opcional com chave estrangeira para
`missions(id)`. Run sem Missão mantém `missionId: null`, os mesmos eventos e o
mesmo fluxo de criação, Retry e resposta humana de antes. Na criação e no
Retry, o vínculo é aceito somente para Missão existente e do mesmo projeto do
Run; caso contrário a operação é recusada com `400` sem criar Run nem sucessor.

## API e CLI

- `POST /api/missions` cria a Missão; `GET /api/missions[?projectId=ID]` lista;
  `GET /api/missions/:id` inspeciona a Missão e seus Runs (`runs`).
- `GET /api/runs?missionId=ID` lista somente os Runs da Missão; o detalhe do
  Run expõe `mission` e `run.missionId`.
- `POST /api/runs` aceita `missionId` opcional; `POST /api/runs/:id/requeue`
  aceita `missionId` opcional e, quando omitido, herda a Missão do Run
  bloqueado. `missionId: null` limpa o vínculo no Retry. A resposta humana
  propaga a Missão do Run bloqueado.
- CLI: `mission create [--id ID] --name NAME --project PROJECT [--scope JSON]
  [--json]`, `missions [--project ID] [--json]`, `mission show MISSÃO
  [--json]`, `mission runs MISSÃO [--json]`, `runs [--mission MISSÃO]
  [--json]`, `run create ... --mission MISSÃO` e `run retry RUN --mission
  MISSÃO`.

## Auditoria sem segredos

A criação grava `mission.created` com `{ missionId, projectId, name,
scopeKeys }` (somente as chaves ordenadas do escopo, nunca os valores). O
vínculo grava `run.mission-linked` com `{ runId, projectId, missionId, source:
"create" | "retry" | "human-response", previousRunId? }`; `run.created` e
`run.retry` incluem `missionId` apenas quando há vínculo. Prompt, resposta
humana, valores de escopo e segredos nunca entram nesses eventos.

## Testes e limites

Testes herméticos cobrem a validação no domínio e o contrato HTTP de criação,
listagem, inspeção, vínculo, recusa e ausência de Missão; o piloto real cobre
PostgreSQL, API e CLI com criação, vínculo na criação/Retry/resposta humana,
herança e troca de Missão, recusa de Missão inexistente ou de outro projeto,
listagem de Runs por Missão e eventos sem segredos. A Missão ainda não
seleciona Runner/modelo nem aplica orçamento: esses comportamentos pertencem
aos tickets #78 e #82.
