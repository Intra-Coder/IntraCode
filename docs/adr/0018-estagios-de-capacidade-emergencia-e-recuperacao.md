# Estágios de capacidade calculados pelo Orchestrator com emergência e recuperação verificada

O estágio de capacidade era calculado localmente pelo Runner como um subproduto de
`evaluateCapacity`, sem ajustar a concorrência efetiva, sem considerar saúde de dependências e sem
registrar transições auditáveis. Um estágio `emergency` não bloqueava novas Tasks e não havia como
sair de `emergency`/`recovery` com verificação explícita. Este ADR registra o cálculo determinístico
dos estágios, a autoridade do Orchestrator, a persistência das transições e os contratos de API,
CLI e dashboard.

## Cálculo determinístico

`evaluateCapacityStage` (`@software-factory/core`) recebe snapshot de métricas, política de
margens do Runner (`CapacityPolicy`), estágio anterior e, opcionalmente, a confirmação explícita de
verificação de recuperação. O resultado é determinístico e contém:

- `stage`: `normal`, `attention`, `pressure`, `critical`, `emergency` ou `recovery`;
- `baseStage`: estágio derivado apenas das métricas e dependências;
- `reasons`: motivos legíveis que determinaram o estágio;
- `values`: métricas e limites usados (disco livre, memória disponível, carga por CPU, uso de CPU,
  pressão de memória, `activeRuns`, margens, dependências e sinais indisponíveis);
- `effectiveMaxConcurrentRuns`, `effectiveMargins`, `blocked`, `recoveryRequired`,
  `transitioned` e `verificationAccepted`.

Regras de severidade, da mais grave para a menos grave:

1. **emergency**: qualquer dependência reportada como `unavailable` ou `degraded` (por exemplo,
   `postgresql` em recuperação), com motivo e valores da dependência;
2. **critical**: sinal obrigatório não medido (`cpu`, `load`, `memory`, `disk`), carga por CPU acima
   de `maxLoadPerCpu * 1.5`, uso de CPU `>= 95%`, memória abaixo de `minFreeMemoryMb` ou
   `memoryPressure: critical`, disco livre `<= 0`;
3. **pressure**: carga por CPU acima de `maxLoadPerCpu`, uso de CPU `>= 85%`, memória disponível
   abaixo de `minFreeMemoryMb + memoryReserveMb` ou `memoryPressure: warning`, disco livre abaixo
   de `minFreeDiskMb`;
4. **attention**: carga por CPU acima de `0.75 * maxLoadPerCpu`, uso de CPU `>= 65%`, memória abaixo
   de `2 * minFreeMemoryMb + memoryReserveMb` ou disco livre abaixo de
   `minFreeDiskMb + diskReserveMb`;
5. **normal**: nenhum dos limites acima.

O runner envia métricas e dependências; o Orchestrator recalcula o estágio no heartbeat usando as
margens cadastradas e as limitações de medição declaradas. O campo `stage` recebido do Runner não é
confiado como autoridade e é sobrescrito nas métricas persistidas.

## Concorrência efetiva e margens

`effectiveCapacityForStage` reduz a concorrência máxima e amplia as margens conforme o estágio:

| Estágio | Fator de concorrência | Fator de margem |
|---|---|---|
| `normal` | 1 | 1 |
| `attention` | 0,75 (mínimo 1) | 1,01 |
| `pressure` | 0,5 (mínimo 1) | 1,5 |
| `critical` | 0,25 (mínimo 1) | 2 |
| `recovery` | 0,25 (mínimo 1) | 1,5 |
| `emergency` | 0 (bloqueado) | 2 |

O fator de margem multiplica `minFreeDiskMb`, `minFreeMemoryMb`, `diskReserveMb` e
`memoryReserveMb` e divide `maxLoadPerCpu`. `evaluateCapacity` usa a política efetiva para admitir
Runs e `selectRunnerForRun` usa o estágio persistido do candidato. Assim, `pressure` reduz a
concorrência efetiva e estreita as margens antes de negar capacidade.

## Transições, emergência e recuperação

Cada mudança de estágio persiste um evento `capacity.stage-changed` com `runnerId`, `from`, `to`,
`reason`, `reasons`, `values`, `effectiveMaxConcurrentRuns`, `effectiveMargins` e, quando aplicável,
`verified`. Eventos não contêm prompts nem segredos.

- `emergency` bloqueia novas Tasks globalmente: em `claimNextRun`, antes da seleção, um Run
  `queued` é marcado `blocked` com `result.reason: "emergency"`, `selection.emergency` e evento
  `capacity.denied` com `reason: "emergency"` e os motivos/valores dos Runners em emergência. Não
  há Reserva de capacidade, raiz de runtime, worktree nem processo.
- Quando as dependências e métricas deixam de caracterizar `emergency`, o estágio passa a
  `recovery`, com concorrência efetiva 1, e permanece em `recovery` até verificação explícita.
- A verificação pode ser enviada por `POST /api/runners/:id/recovery/verify` (corpo opcional
  `{ verifiedBy?, note? }`) ou por `recoveryVerified: true` no heartbeat. Só é aceita quando o
  estágio anterior é `recovery` e as métricas/dependências atuais produziriam `normal`; caso
  contrário responde 409/registra `capacity.recovery-denied` ou o heartbeat permanece em
  `recovery`. A verificação aceita grava `recovery_verified_at` e o evento de transição
  `recovery -> normal` com motivo `recovery verified`.

## Persistência

A tabela `runners` ganha colunas aditivas:

- `capacity_stage text NOT NULL DEFAULT 'normal'`;
- `stage_updated_at timestamptz`;
- `recovery_verified_at timestamptz`;
- `stage_details jsonb NOT NULL DEFAULT '{}'` com `baseStage`, `reasons`, `values` e metadados da
  última verificação.

O heartbeat atualiza essas colunas na mesma transação que grava `metrics`, `last_seen` e eventos de
reconciliação. Migrações usam `ADD COLUMN IF NOT EXISTS` e preservam histórico existente.

## API, CLI e dashboard

- `GET /api/runners` e `GET /api/status` expõem, por Runner, `stage`, `metrics.stage`,
  `effectiveMaxConcurrentRuns`, `effectiveMargins`, `stageReasons`, `stageValues`,
  `stageUpdatedAt`, `recoveryVerifiedAt`, `capacityReservations` (Reservas ativas do Runner) e
  `pendingCapacityReservations` (contagem de ativas). `/api/status` também inclui
  `capacityReservations` ativas no topo.
- `GET /api/events?runnerId=&type=&limit=` consulta eventos de auditoria, inclusive transições de
  estágio sem `run_id`.
- A CLI mostra estágio, concorrência efetiva, motivo do estágio e Reservas de capacidade em
  `status`/`runners`, adiciona `capacity-reservations [--state ...] [--runner ID] [--run ID]` e
  `runner verify-recovery RUNNER_ID [--verified-by] [--note]`.
- O dashboard exibe Estágio, Concorrência efetiva e Reservas de capacidade por Runner, além da
  contagem de Runners em `emergência` no resumo.

## Consequências

- A decisão de estágio e de capacidade efetiva é auditável e reproduzível a partir de métricas,
  política e dependências, sem depender de estado local do Runner.
- `emergency` é global por afetar a coordenação; Runners permanecem consultáveis e voltam a operar
  somente após a transição `recovery -> normal` verificada.
- O piloto cobre pressão reduzindo concorrência (`pressure`), `emergency` bloqueando Run com motivo
  de dependência (`postgresql` em recuperação), `recovery` retido até verificação e retomada de Run
  após a verificação, além da exposição em API, CLI e dashboard.

## Atualização — correções da revisão da spec #6

O portão global de `emergency` considera apenas Runners com heartbeat saudável no TTL; Runners
vencidos (stale) permanecem no histórico e fora da seleção, mas não bloqueiam novas Tasks. A
verificação de recuperação aceita também um Runner stale em `emergency` quando as métricas
persistidas produziriam `normal`, e existe reset explícito para o latch stale em `emergency` ou
`recovery` (`POST /api/runners/:id/recovery/reset`, CLI `runner reset-stage`), que só é aceito com
heartbeat vencido, transita para `normal` com evento `capacity.stage-changed` motivo
`stale runner reset` e não torna o Runner elegível até heartbeat fresco e reconciliação. O
heartbeat preserva `stage_details.verification` da última verificação em vez de sobrescrevê-lo.
