# Fallback de saturação de Runner transfere Run ativo para outro Runner elegível com Oferta confirmada

O ticket #83 resolve o limite deixado pelo ADR 0068: uma falha classificada
como `runner-saturation` precisa trocar apenas a dimensão `runner`, escolhendo
deterministicamente outro Runner elegível com heartbeat saudável, capacidade e
Oferta confirmada antes de qualquer runtime, ou bloquear o Run sem novo
processo. Este ADR registra a seleção, a transação de transferência, o contrato
de `permit`/Runner, a auditoria e os limites, sujeito aos ADRs 0003, 0005,
0020, 0027, 0036, 0038 e 0042.

## Seleção determinística do novo Runner

`selectRunnerFallbackExecution` (`@software-factory/core`) combina a seleção
de Runners da spec 0.2 com `selectExecution`:

- exclui o Runner anterior e aplica aos demais os mesmos filtros de claim:
  Task suportada, política de perfis/kinds, heartbeat saudável, portão de
  reconciliação, estágio de capacidade, consumo atual, Reservas pendentes,
  concorrência por projeto e estimativa recalibrada por consumo;
- a escolha entre elegíveis é determinística (perfil preferido, folga de
  capacidade, recência do heartbeat e id);
- o Runner anterior entra nas rejeitadas com motivo
  `fallback cause runner-saturation must change one of runner`, e os demais
  inelegíveis entram com seus motivos (heartbeat, capacidade, política);
- `selectExecution` recebe o fallback `runner-saturation`, mantém `model`,
  `provider`, `effort` e `harness` travados na tentativa anterior e escolhe a
  mesma spec no novo Runner; os demais Runners elegíveis aparecem como
  alternativas ordenadas e não selecionadas;
- sem alternativa elegível a decisão é `blocked` com
  `blockedReason: "no-eligible-alternative"`, rejeições auditáveis e nenhuma
  escrita no Run.

## Transferência transacional

O `POST /api/runs/:id/permit` deriva a causa do último `model.failed`
normalizado. Para `runner-saturation` sem fallback pendente, chama
`store.transferRunForRunnerSaturation`, que na mesma transação (lock de
autoridade, lock de seleção de capacidade e linha do Run travada):

1. valida Run ativo, detentor anterior, token de fencing e política atual;
2. coleta Runners, Reservas de capacidade e histórico de consumo e calcula a
   decisão pelo contrato acima;
3. sem escolha retorna a decisão bloqueada sem alterar o Run;
4. com escolha valida o escopo de host dos recursos compartilhados antes de
   qualquer liberação, libera Oferta e Reservas antigas com motivo
   `runner-saturation`, readquire recursos compartilhados para o novo Runner,
   incrementa `fencing_token` em uma época, mantém `attempts` intacto (a
   tentativa anterior e o histórico continuam contando para `maxAttempts` e
   para a numeração de tentativas), atribui o Run ao novo Runner com
   `runs.selection.decision` e `pendingFallback` (causa e tentativa anterior),
   e cria nova Oferta e Reserva de capacidade `pending`; conflito de escopo ou
   de recurso ocupado faz rollback completo da transação, preservando Oferta,
   Reservas e autoridade antigas para o bloqueio limpo;
5. grava `offer.created`, `capacity.reserved`, `run.assigned` e
   `selection.decided` com causa, alternativas, escolha e resultado sem
   segredos na mesma transação, e o `permit` responde
   `{ transferred: true, toRunnerId, fallback, selection, offer,
   capacityReservation, fencingToken }` ao detentor antigo somente após o
   commit.

O novo Runner descobre a Oferta pelo claim normal e precisa confirmá-la
(`POST /api/offers/:id/confirm`) antes de qualquer runtime; a confirmação
revalida heartbeat e capacidade e ativa a Reserva. Só então o novo Runner cria
worktree/runtime e chama `permit`. O `permit` do novo detentor usa o contexto
`pendingFallback`, mantém a spec/esforço anteriores via `selectExecution`,
limpa o `pendingFallback` ao persistir a decisão e reserva a tentativa na
sequência do histórico preservado.

O detentor antigo, ao receber `transferred`, encerra o loop sem iniciar novo
processo do Harness e preserva o runtime local; a nova época de fencing
rejeita suas escritas posteriores com `fencing.rejected`. Eventos de limpeza
rejeitados para o antigo detentor (403/404/409) são registrados no manifesto
como já tentados, para que o sweep periódico não fique repetindo um evento
fenced nem deixe de reivindicar trabalho novo.

## Bloqueio sem alternativa

Quando a decisão de transferência não tem escolha, o `permit` segue o caminho
do ADR 0068: persiste a decisão rejeitada, grava `selection.decided`, bloqueia
o Run com `result.reason: "fallback-blocked"`, `result.fallback` (causa,
dimensões, restrições, tentativa anterior, `blockedReason`, rejeições),
`fallback.blocked` e impedimento legível. Nenhuma tentativa, Oferta, Reserva
ou processo do Harness é criado.

## Auditoria, API e CLI

- `GET /api/runs/:id/selection` expõe `selection.selectedRunnerId`,
  `selection.evaluations` (Runners elegíveis/ineligíveis e motivos) e
  `decision` com `fallback` (causa, dimensões permitidas/alteradas,
  restrições, alternativas e resultado);
- `GET /api/runs/:id` expõe `selectionDecision`, ofertas liberadas/confirmadas,
  Reservas e o detentor vigente;
- eventos `selection.decided` (uma vez na transferência e outra no `permit` do
  novo Runner), `model.failed`, `offer.*`, `capacity.*`, `fencing.rejected`,
  `fallback.blocked` e `run.assigned` não contêm prompt, raciocínio privado
  nem segredos;
- `bun run sf -- run selection RUN_ID [--json]`, `run show RUN_ID` e `runs`
  mostram a causa, dimensões alteradas, alternativas com `@runner`, escolha
  efetiva e resultado; a explicação formatada inclui o Runner mesmo quando há
  uma única alternativa elegível.

## Verificação e limites

`bun run check` cobre a seleção determinística (heartbeat, capacidade,
política, Runner anterior excluído, alternativas elegíveis, bloqueio sem
alternativa) no domínio e no `permit`, preservação de modelo/esforço/Task/
política, Oferta pendente e nova época de fencing, bloqueio sem tentativa nem
processo, `pendingFallback` no `permit` do novo Runner e limpeza fenced sem
retry infinito. O piloto cobre dois Runners reais com identidades/raízes
distintas e remoto Git local: troca de Runner com o mesmo modelo/esforço e
Oferta confirmada antes do runtime, auditoria em API/CLI sem segredos, e
bloqueio limpo quando o outro Runner real não é elegível pela política, sem
nova Oferta nem segundo processo.

A reatribuição de Run órfão por perda de detentor continua regida pelo ADR
0027 e pela política opt-in `reassignment`; o fallback de saturação não exige
essa política, não copia runtime local do Runner antigo e não o remove.
