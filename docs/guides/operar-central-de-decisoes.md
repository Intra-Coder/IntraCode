# Operar a Central de decisões

Você lê a Central de decisões, executa Operações estruturadas, resolve pendências, responde a Runs bloqueados e despacha Comandos em linguagem natural. Ao final, a trilha de auditoria mostra cada decisão de política, a escolha efetiva e o resultado.

## Antes de começar

- O projeto consumidor está cadastrado e há Runs ou Operações de teste. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md).
- Você entende [Central de decisões](../learn/delivery.md#central-de-decisoes), [Operação estruturada](../learn/delivery.md#operacao-estruturada) e [Decisão de política](../learn/delivery.md#decisao-de-politica). O catálogo cobre os tipos de operação em [`OperationKind`](../reference/core/operations.md#OperationKind) e as decisões possíveis em [`OperationDecision`](../reference/core/operations.md#OperationDecision).
- Você entende [Autonomia](../learn/delivery.md#autonomia), [Pausa e retomada](../learn/queues-and-maintenance.md#pausa-e-retomada) e [Regime de fila](../learn/queues-and-maintenance.md#regime-de-fila).
- Você entende [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Retry](../learn/context-and-recovery.md#retry) e [Linhagem](../learn/context-and-recovery.md#linhagem).

## Passos

### 1. Leia a Central de decisões

A central reúne Runs bloqueados, contexto verificado, artefatos, decisões pendentes, revisões, aprovações, filas e os cinco estados de aceite.

```sh
bun run sf -- decisions --project exemplo
bun run sf -- decisions --project exemplo --json
bun run sf -- queues --project exemplo
bun run sf -- status
```

Use `--json` quando for filtrar campos. A leitura é sanitizada e não mostra segredos nem raciocínio privado. Consulte [`decisions`](../reference/cli.md#decisions), [`queues`](../reference/cli.md#queues) e [`status`](../reference/cli.md#status).

### 2. Execute Operações estruturadas

Criar um Trigger e pausar ou retomar implementações passam pela mesma camada de operações. A pausa e a retomada exigem Autonomia nível 2 na natureza `control` e confirmação humana estruturada.

```sh
bun run sf -- trigger create \
  --project exemplo \
  --task explore \
  --ticket OPS-1 \
  --prompt "Liste a estrutura do repositório e os pontos de atenção." \
  --author operador \
  --reason "Run de leitura para conferir a central" \
  --json

bun run sf -- implementations pause \
  --project exemplo \
  --reason "drenar fila de revisão" \
  --author operador \
  --confirm \
  --json

bun run sf -- queues --project exemplo

bun run sf -- implementations resume \
  --project exemplo \
  --reason "fila drenada" \
  --author operador \
  --confirm \
  --json
```

`--confirmed-by NOME` substitui `--confirm` quando a confirmação vem de outro ator. Sem confirmação, a operação retorna `requires-confirmation`, fica pendente na central e não altera o regime. Consulte [`trigger create`](../reference/cli.md#trigger-create), [`implementations pause`](../reference/cli.md#implementations-pause) e [`implementations resume`](../reference/cli.md#implementations-resume).

### 3. Resolva decisões pendentes

Uma operação sem confirmação fica persistida em `pendingDecisions`. Consulte o `operationId` e aprove, rejeite ou cancele com motivo.

```sh
# Gera uma pendência sem confirmar a pausa.
bun run sf -- implementations pause \
  --project exemplo \
  --reason "aguardar revisão" \
  --author operador

bun run sf -- decisions --project exemplo --json
```

Copie o `operationId` da pendência e use o prefixo `operation:` no alvo de aprovação ou rejeição.

```sh
bun run sf -- decision approve operation:OPERATION_ID \
  --reason "pausa aprovada" \
  --author operador \
  --json

bun run sf -- decision reject operation:OPERATION_ID \
  --reason "pausa rejeitada" \
  --author operador \
  --json

bun run sf -- operation cancel OPERATION_ID \
  --reason "operação cancelada" \
  --author operador \
  --confirm \
  --json
```

A aprovação executa o alvo pela mesma camada de operações e só persiste a resolução quando ele é aceito. A rejeição registra o motivo sem aplicar o efeito. O cancelamento exige confirmação e mantém o alvo como registro histórico, sem aplicar o efeito. Veja [`decision approve`](../reference/cli.md#decision-approve), [`decision reject`](../reference/cli.md#decision-reject) e [`operation cancel`](../reference/cli.md#operation-cancel).

### 4. Responda a um Run bloqueado ou repita-o

A resposta humana exige motivo e conteúdo JSON estruturado. Ela cria um Run novo vinculado ao bloqueado e preserva o Run anterior.

```sh
RUN_ID=cole-o-id-do-run-bloqueado

bun run sf -- run respond "$RUN_ID" \
  --reason "resposta do operador" \
  --content '{"decisao":"continuar com escopo reduzido","observacao":"revisar o teste X"}' \
  --author operador \
  --json

bun run sf -- run retry "$RUN_ID" \
  --reason "repetir após ajuste de política" \
  --author operador \
  --json

bun run sf -- run show NOVO_RUN_ID
bun run sf -- run lineage NOVO_RUN_ID
```

Texto livre em `--content` é recusado. Uma resposta repetida com o sucessor ainda ativo devolve o mesmo Run. `run retry` também aceita `--mission MISSION_ID` para vincular ou trocar a Missão do sucessor. Consulte [`run respond`](../reference/cli.md#run-respond), [`run retry`](../reference/cli.md#run-retry) e [`run lineage`](../reference/cli.md#run-lineage).

### 5. Despache Comandos em linguagem natural

O comando é interpretado deterministicamente como uma Operação estruturada proposta. Ele passa pela política e pela Autonomia antes de qualquer efeito. Operações de controle, integração ou publicação exigem `--confirm` ou `--confirmed-by`.

```sh
bun run sf -- command \
  "Pausar implementações porque drenar fila" \
  --project exemplo \
  --author operador \
  --confirm \
  --json

bun run sf -- command \
  "Retomar implementações porque fila drenada" \
  --project exemplo \
  --author operador \
  --confirm \
  --json

bun run sf -- command \
  "Criar trigger para a task explore do ticket NL-1: inspecionar o repositório" \
  --project exemplo \
  --author operador \
  --json
```

Sem `--confirm`, o comando privilegiado retorna erro HTTP `428` e deixa a proposta pendente na central, sem efeito. Uma recomendação enviada em `--recommendation JSON` fica separada da escolha efetiva e nunca autoriza o efeito. Veja [Comando em linguagem natural](../learn/delivery.md#comando-em-linguagem-natural) e [`command`](../reference/cli.md#command).

### 6. Consulte a trilha de auditoria

```sh
bun run sf -- operations --project exemplo --json
bun run sf -- operations --project exemplo --kind pause-implementations --limit 10 --json
```

Cada registro traz ator, entrada, políticas aplicáveis, alternativas, recomendação, escolha efetiva, resultado e limpeza. A auditoria é sanitizada: segredos são redigidos e chaves de raciocínio privado são removidas. Consulte [`operations`](../reference/cli.md#operations).

### 7. Converse com o Despachante

Pergunte ou peça em português. A resposta leva o tempo de um Run. Um comando que pede confirmação espera por você, aqui e na central.

```sh
bun run sf -- dispatch ask \
  --project exemplo \
  --message "O que está parado? Cancele o que não anda." \
  --author operador

bun run sf -- dispatch list
bun run sf -- dispatch authorize COMMAND_ID --author operador
bun run sf -- dispatch discard COMMAND_ID --author operador
```

Leia o que ele pode fazer em [Despachante](../learn/dispatcher.md#despachante). Consulte [`dispatch ask`](../reference/cli.md#dispatch-ask).

### 8. Revise o que os agentes escolheram

Uma [Escolha](../learn/dispatcher.md#escolha) não bloqueia nada. Mantenha, ou mude para a sua opção, que pode ser diferente das alternativas.

```sh
bun run sf -- choices list --project exemplo

bun run sf -- choices keep CHOICE_ID \
  --project exemplo \
  --reason "está bom assim" \
  --author operador

bun run sf -- choices change CHOICE_ID \
  --project exemplo \
  --answer "exportar em PDF" \
  --reason "o cliente pediu" \
  --author operador
```

Mudar devolve o Run que fará a troca. Consulte [`choices change`](../reference/cli.md#choices-change).

## Resultado completo

```sh
PROJECT=exemplo

bun run sf -- decisions --project "$PROJECT"

bun run sf -- trigger create \
  --project "$PROJECT" \
  --task explore \
  --ticket OPS-1 \
  --prompt "Liste a estrutura do repositório e os pontos de atenção." \
  --author operador \
  --reason "Run de leitura para conferir a central" \
  --json

bun run sf -- implementations pause \
  --project "$PROJECT" \
  --reason "drenar fila de revisão" \
  --author operador \
  --confirm \
  --json

bun run sf -- queues --project "$PROJECT"

bun run sf -- command \
  "Pausar implementações porque aguardar revisão" \
  --project "$PROJECT" \
  --author operador \
  --json

# O comando acima retorna 428 e deixa uma operação pendente sem efeito.
# Copie o operationId em decisions --json e aprove a pausa:
bun run sf -- decision approve operation:OPERATION_ID \
  --reason "pausa aprovada" \
  --author operador \
  --json

bun run sf -- command \
  "Retomar implementações porque fila drenada" \
  --project "$PROJECT" \
  --author operador \
  --confirm \
  --json

bun run sf -- operations --project "$PROJECT" --json
bun run sf -- decisions --project "$PROJECT"
```

<details>
<summary>Ver fluxo de rejeição, cancelamento e resposta a bloqueio</summary>

```sh
bun run sf -- decision reject operation:OPERATION_ID \
  --reason "pausa rejeitada" \
  --author operador \
  --json

bun run sf -- operation cancel OPERATION_ID \
  --reason "operação cancelada" \
  --author operador \
  --confirm \
  --json

bun run sf -- run respond RUN_ID \
  --reason "resposta do operador" \
  --content '{"decisao":"continuar com escopo reduzido"}' \
  --author operador \
  --json

bun run sf -- run retry RUN_ID \
  --reason "repetir após ajuste" \
  --author operador \
  --json

bun run sf -- run lineage NOVO_RUN_ID
```

</details>
