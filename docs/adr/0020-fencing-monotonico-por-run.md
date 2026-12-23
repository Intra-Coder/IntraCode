# Fencing monotônico por Run rejeita escritas de detentor expirado

Com múltiplos Runners e perda de contato, um detentor antigo podia continuar
publicando artefatos, eventos, transições de status ou pedidos de permit depois
que seu lease expirava e outro detentor assumia a mesma entrega. O PRD exige que
um agente desconectado não continue escrevendo depois que outro assume (§8,
regra 4) e o INC-11 registrava que o fencing por época ainda não existia. Este
ADR registra o token monotônico por Run, sua propagação para Ofertas, leases e
Reservas, a validação na autoridade persistente e a exposição do detentor.

## Token monotônico e persistência

Cada Run passa a ter `fencing_token` (`bigint`, começa em `0`). Quando o
Orchestrator cria uma nova Oferta para o Run (claim de um Run `queued`), a
mesma transação incrementa `runs.fencing_token` e grava esse valor na Oferta
(`runner_offers.fencing_token`), na Reserva de capacidade pendente
(`capacity_reservations.fencing_token`) e nas reservas de recursos
compartilhados adquiridas (`shared_resource_reservations.fencing_token`). O
token nunca diminui: cada novo detentor recebe uma época estritamente maior que
a anterior. Reivindicar novamente a mesma Oferta pendente devolve o mesmo token,
sem incremento nem eventos duplicados.

`POST /api/offers/:id/confirm` exige que o token da Oferta ainda seja o token
vigente do Run; uma Oferta de época anterior é rejeitada e registra
`fencing.rejected` (`operation: "confirm"`, `reason: "stale-token"`). A
confirmação devolve o token em `run`, `offer` e `capacityReservation`. O Runner
persiste o token no seu Manifesto (`fencingToken`) e o envia em todas as
escritas seguintes, inclusive na entrega, limpeza e reconciliação após
reinício.

## Escritas exigem o token vigente

Toda escrita aceita pelo Orchestrator para um Run existente exige o
`fencingToken` numérico inteiro positivo igual ao `runs.fencing_token` atual:

- `POST /api/runs/:id/status`;
- `POST /api/runs/:id/artifacts`;
- `POST /api/runs/:id/events` (eventos de tentativa/execução; eventos
  `resource.*` e `fencing.*` continuam gerados pelo Orchestrator);
- `POST /api/runs/:id/permit` (confirmação de duas fases e pedido de modelo);
- `POST /api/runs/:id/progress` e progresso no heartbeat
  (`progress.fencingToken`).

Além da verificação de autorização, as atualizações SQL de status, artefato,
tentativa de modelo e progresso incluem `fencing_token = $token` na condição de
escrita. Assim, uma corrida entre detentor antigo e novo é decidida no
PostgreSQL: apenas o token vigente vence, mesmo que a verificação e a escrita
sejam concorrentes. Os testes de concorrência cobrem transição de status,
artefato, evento, permit e progresso simultâneos entre tokens antigo e novo.

O endpoint de eventos sem Run persistido mantém o comportamento append-only
para eventos `cleanup.*` de manifestos legados/sintéticos; Runs reais sempre
exigem o token vigente.

## Rejeição auditável sem segredos

Um token ausente/malformado responde `400`; um token antigo, inválido (maior que
o vigente) ou de outro detentor responde `409`. Cada rejeição grava um evento
`fencing.rejected` com apenas metadados fixos:

```json
{
  "runId": "...",
  "operation": "status|artifact|event|permit|progress|confirm",
  "runnerId": "runner-antigo",
  "presentedToken": 1,
  "reason": "missing-token|stale-token|invalid-token|holder-mismatch",
  "currentFencingToken": 2,
  "currentRunnerId": "runner-novo"
}
```

Nenhum payload, prompt, conteúdo de artefato, caminho ou credencial entra no
evento. As respostas de erro expõem `error` e `fencing: { reason,
currentFencingToken, currentRunnerId }`. O Runner trata `409` de autoridade como
perda de escrita e interrompe o processo preservando a worktree, sem tentar
sobrescrever o Run.

## Estado do detentor em API e CLI

`resolveRunHolder` calcula o estado do detentor a partir do Run e das Ofertas e
Reservas da época vigente (ignorando épocas antigas): `runnerId`,
`fencingToken`, `active`, `offerId`, `offerState`, `leaseExpiresAt`,
`capacityReservationId`, `capacityReservationState` e `expiresAt`. `GET
/api/runs/:id` e `GET /api/runs` expõem `holder`; Runs, Ofertas e Reservas
expõem `fencingToken`. A CLI mostra o token em `run show`, `offers`,
`capacity-reservations`, `runners` e `status` (texto e `--json`), incluindo a
linha `Detentor` em `run show`. Eventos `fencing.rejected` também aparecem em
`GET /api/events?type=fencing.rejected`.

## Limites

A política de reatribuição de um Run órfão a outro Runner usa este mesmo token
e pertence à ticket de reatribuição da spec 7; este ADR garante o primitivo de
fencing e a rejeição de escritores antigos assim que outro detentor assume uma
nova época. Retenção e invalidação por avanço de base permanecem nas suas
próprias decisões.
