# Operar Retro e Ratchet

Você configura o Orçamento e a capacidade dedicados à manutenção, gera e decide Propostas Retro e opera a Task Ratchet com Itens de dívida delimitados. Ao final, `maintenance` e `ratchet` mostram limites, seleções, Runs e PRs sem consumir a operação principal.

## Antes de começar

- O projeto consumidor está cadastrado e tem Runners com perfil elegível para as Tasks de manutenção. Para gerar uma Proposta Retro, existem PRs integrados no recorte configurado. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md).
- Você entende [Orçamento e capacidade de manutenção](../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao), [Proposta Retro](../learn/queues-and-maintenance.md#proposta-retro) e [Decisão de proposta Retro](../learn/queues-and-maintenance.md#decisao-de-proposta-retro).
- Você entende [Task Ratchet](../learn/queues-and-maintenance.md#task-ratchet) e [Item de dívida delimitado](../learn/queues-and-maintenance.md#item-de-divida-delimitado).
- O projeto tem [Autonomia](../learn/delivery.md#autonomia) nível 1 ou superior para a Task Ratchet e nível 2 na natureza `control` para decidir uma Proposta Retro.

## Passos

### 1. Configure os limites dedicados de manutenção

Sem orçamento e capacidade dedicados configurados, Runs `retro` e `ratchet` ficam bloqueados com motivo registrado, sem Oferta, Reserva de capacidade, runtime, worktree ou processo.

```sh
bun run sf -- maintenance set \
  --project exemplo \
  --budget-usd 20 \
  --max-concurrent 1 \
  --json

bun run sf -- maintenance --project exemplo
bun run sf -- maintenance show exemplo
```

`maintenance set` aceita um ou ambos os limites. O orçamento usa o escopo `maintenance` do projeto; a capacidade limita Runs de manutenção ativos ao mesmo tempo. Consulte [`maintenance set`](../reference/cli.md#maintenance-set) e [`maintenance show`](../reference/cli.md#maintenance-show). O estado retornado segue [`MaintenanceLimitState`](../reference/core/operations.md#MaintenanceLimitState).

### 2. Gere uma Proposta Retro

Configure o gatilho padrão por amostra de PRs integrados ou por período. Os dois modos não podem ser combinados.

```sh
bun run sf -- retro configure exemplo --sample 5 --json

# Alternativa por período:
bun run sf -- retro configure exemplo \
  --since 2026-12-01T00:00:00Z \
  --until 2026-12-19T00:00:00Z \
  --json
```

Dispare a coleta e consulte a proposta pendente. Gerar a proposta não cria Trigger nem Run.

```sh
bun run sf -- retro trigger exemplo --requested-by operador --json
bun run sf -- retro proposals --project exemplo --status pending --json
bun run sf -- retro show PROPOSAL_ID --json
```

Se não houver PR integrado no recorte, o comando retorna erro sem criar proposta. Se os limites dedicados bloquearem, o motivo aparece na resposta e nos eventos. Consulte [`retro configure`](../reference/cli.md#retro-configure), [`retro trigger`](../reference/cli.md#retro-trigger) e [`retro show`](../reference/cli.md#retro-show). O formato é [`RetroProposalView`](../reference/core/retro-ratchet.md#RetroProposalView).

### 3. Decida a Proposta Retro

A decisão humana aceita, rejeita ou arquiva a proposta com motivo. Somente o aceite explícito cria Trigger e Run vinculados à proposta.

```sh
bun run sf -- retro accept PROPOSAL_ID \
  --reason "proposta aprovada para o próximo ciclo" \
  --author operador \
  --json

bun run sf -- retro reject PROPOSAL_ID \
  --reason "evidência insuficiente" \
  --author operador \
  --json

bun run sf -- retro archive PROPOSAL_ID \
  --reason "fora do escopo atual" \
  --author operador \
  --json
```

Rejeição e arquivamento registram o motivo, removem a proposta da fila de pendências e não criam trabalho. Repetir a decisão em uma proposta já resolvida é recusado e auditado. Consulte [`retro accept`](../reference/cli.md#retro-accept), [`retro reject`](../reference/cli.md#retro-reject) e [`retro archive`](../reference/cli.md#retro-archive).

### 4. Configure a Task Ratchet e cadastre um Item de dívida delimitado

A configuração define o relógio e os limites do PR pequeno. O item de dívida delimita área, caminhos, evidência e limites próprios.

```sh
bun run sf -- ratchet configure \
  --project exemplo \
  --enable \
  --interval-seconds 3600 \
  --max-files 5 \
  --max-changed-lines 200 \
  --json

bun run sf -- ratchet debt add \
  --project exemplo \
  --key docs-readme-fix \
  --title "Corrigir exemplo do README" \
  --description "Ajustar o exemplo de configuração local." \
  --area docs \
  --paths README.md \
  --evidence "incident:DOC-1,review:exemplo" \
  --priority 80 \
  --max-files 1 \
  --max-changed-lines 40 \
  --json

bun run sf -- ratchet debt-items --project exemplo --status open --json
```

Os limites padrão são 5 arquivos e 200 linhas alteradas. O escopo efetivo da seleção é o mínimo entre a configuração do projeto e o limite do item. Consulte [`ratchet configure`](../reference/cli.md#ratchet-configure), [`ratchet debt add`](../reference/cli.md#ratchet-debt-add) e [`ratchet debt-items`](../reference/cli.md#ratchet-debt-items). A configuração retornada segue [`RatchetConfigView`](../reference/core/retro-ratchet.md#RatchetConfigView).

### 5. Dispare a Ratchet e acompanhe a entrega

O disparo por relógio avalia se a Task está devida; o disparo por política força o gatilho quando a configuração está habilitada. Ambos respeitam os limites dedicados e escolhem um único item `open` por prioridade, criação e chave.

```sh
bun run sf -- ratchet tick --project exemplo --json
bun run sf -- ratchet trigger --project exemplo --source policy --json
bun run sf -- ratchet --project exemplo --json
```

Copie o `RUN_ID` retornado e acompanhe o Run. A seleção grava escopo, evidência e o artefato checksumado `ratchet-selection`. O PR pequeno segue o Contrato de entrega de código, a Revisão automatizada e a Task Integration validation; mudanças acima dos limites ou fora dos caminhos são recusadas sem PR.

```sh
bun run sf -- run show RUN_ID
bun run sf -- run review RUN_ID
bun run sf -- run validation RUN_ID
bun run sf -- run lineage RUN_ID
```

Somente a Operação estruturada de autorização de integração com Autonomia nível 3 ou superior, confirmação e evidências atuais integra o PR em `dev`; abaixo do nível 3 o impedimento fica auditado e nada muda no remoto.

```sh
bun run sf -- run integrate RUN_ID \
  --author operador \
  --reason "revisão e validação atuais" \
  --branch dev \
  --confirm \
  --json
```

Consulte [`ratchet tick`](../reference/cli.md#ratchet-tick), [`ratchet trigger`](../reference/cli.md#ratchet-trigger), [`ratchet`](../reference/cli.md#ratchet) e [`run integrate`](../reference/cli.md#run-integrate).

### 6. Consulte o estado da manutenção

```sh
bun run sf -- maintenance --project exemplo --json
bun run sf -- maintenance show exemplo --json
bun run sf -- decisions --project exemplo
bun run sf -- status
```

`maintenance` mostra limite, consumo, admissão e Runs bloqueados por `maintenance-budget-unconfigured`, `maintenance-budget-exhausted`, `maintenance-capacity-unconfigured` ou `maintenance-capacity-exhausted`. Propostas Retro pendentes aparecem em `decisions` e `status`.

## Resultado completo

```sh
PROJECT=exemplo

bun run sf -- maintenance set \
  --project "$PROJECT" \
  --budget-usd 20 \
  --max-concurrent 1 \
  --json

bun run sf -- retro configure "$PROJECT" --sample 5 --json
bun run sf -- retro trigger "$PROJECT" --requested-by operador --json
bun run sf -- retro proposals --project "$PROJECT" --status pending --json

# Copie o id da proposta e decida.
bun run sf -- retro accept PROPOSAL_ID \
  --reason "proposta aprovada para o próximo ciclo" \
  --author operador \
  --json

bun run sf -- ratchet configure \
  --project "$PROJECT" \
  --enable \
  --interval-seconds 3600 \
  --max-files 5 \
  --max-changed-lines 200 \
  --json

bun run sf -- ratchet debt add \
  --project "$PROJECT" \
  --key docs-readme-fix \
  --title "Corrigir exemplo do README" \
  --description "Ajustar o exemplo de configuração local." \
  --area docs \
  --paths README.md \
  --evidence "incident:DOC-1,review:exemplo" \
  --priority 80 \
  --max-files 1 \
  --max-changed-lines 40 \
  --json

bun run sf -- ratchet trigger --project "$PROJECT" --source policy --json
bun run sf -- ratchet --project "$PROJECT" --json

# Copie o RUN_ID retornado; aguarde revisão aprovada e validação valid.
bun run sf -- run show RUN_ID
bun run sf -- run review RUN_ID --json
bun run sf -- run validation RUN_ID --json
bun run sf -- run integrate RUN_ID \
  --author operador \
  --reason "revisão e validação atuais" \
  --branch dev \
  --confirm \
  --json

bun run sf -- maintenance show "$PROJECT"
bun run sf -- decisions --project "$PROJECT"
```

<details>
<summary>Ver alternativas de decisão e de operação da Ratchet</summary>

```sh
# Rejeitar ou arquivar uma proposta Retro sem criar trabalho.
bun run sf -- retro reject PROPOSAL_ID --reason "evidência insuficiente" --author operador --json
bun run sf -- retro archive PROPOSAL_ID --reason "fora do escopo atual" --author operador --json

# Avaliar o relógio sem forçar o gatilho por política.
bun run sf -- ratchet tick --project exemplo --json

# Listar todos os itens de dívida e as seleções.
bun run sf -- ratchet debt-items --project exemplo --json
bun run sf -- ratchet --project exemplo --json
```

O estado de manutenção aparece em `maintenance show` com orçamento, capacidade, admissão e Runs bloqueados. Uma saída típica de admissão permitida contém:

```text
Manutenção exemplo: orçamento $20 reservado $0 restante $20 · capacidade 0/1 ativos (restante 1) · admissão permitida
```

</details>
