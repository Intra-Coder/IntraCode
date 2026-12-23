# Revisar e integrar uma entrega

Você acompanha a Revisão automatizada, o ciclo de Rework, a Task Integration validation e as autorizações de aceite, integração e publicação. Ao final, cada transição tem prova vinculada à base e ao commit, e a promoção `dev`→`main` acontece fora da IntraCode.

## Antes de começar

- O projeto consumidor está cadastrado com `--base-branch dev` e com Autonomia nível 3 ou superior para integração; publicação exige nível 4 e ambiente em `--allowed-environments`. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md) e [Autonomia](../learn/delivery.md#autonomia).
- Existe um Run de escrita (`implement` ou `rework`) concluído com [Contrato de entrega de código](../learn/delivery.md#contrato-de-entrega-de-codigo) e [Publicação de código](../learn/delivery.md#publicacao-de-codigo). O publicador isolado envia o branch próprio e abre ou atualiza o PR em rascunho.
- Você entende [Revisão automatizada](../learn/delivery.md#revisao-automatizada), [Revisão independente](../learn/delivery.md#revisao-independente), [Identidade de revisão](../learn/delivery.md#identidade-de-revisao) e [Contrato de revisão](../learn/delivery.md#contrato-de-revisao).
- Você entende [Rework](../learn/delivery.md#rework), [Limite de tentativas de Rework](../learn/delivery.md#limite-de-tentativas-de-rework), [Linhagem de Rework](../learn/delivery.md#linhagem-de-rework) e [Modelo de aceite](../learn/delivery.md#modelo-de-aceite).
- Você entende [Entrega persistida](../learn/delivery.md#entrega-persistida), [Entrega integrada](../learn/delivery.md#entrega-integrada), [Entrega aceita](../learn/delivery.md#entrega-aceita), [Entrega publicada](../learn/delivery.md#entrega-publicada), [Task Integration validation](../learn/context-and-recovery.md#task-integration-validation), [Prova](../learn/context-and-recovery.md#prova) e [Base do projeto](../learn/context-and-recovery.md#base-do-projeto).

## Passos

### 1. Acompanhe a Revisão automatizada

Quando o Run de escrita termina `succeeded`, o Orchestrator agenda a Revisão automatizada em um Run novo, somente leitura e vinculado ao commit exato. Consulte o vínculo, o veredito e os achados.

```sh
RUN_ID=cole-o-id-do-run-de-escrita

bun run sf -- run show "$RUN_ID"
bun run sf -- run review "$RUN_ID"
bun run sf -- run review "$RUN_ID" --json
bun run sf -- runs --json
```

O artefato `review` traz commit avaliado, base, diferencial, verificações, evidências, identidade do revisor, veredito e achados estruturados. Autoaprovação e vínculo divergente são recusados. O estado de aceite aparece em `run show` e `run proofs`; o contrato de saída de aceite usa [`AcceptanceState`](../reference/core/review-acceptance.md#AcceptanceState). Consulte [`run review`](../reference/cli.md#run-review).

### 2. Acompanhe achados e o ciclo de Rework

Um veredito `findings` agenda um Rework em Run novo com os achados delimitados e o commit/base exatos. O ciclo respeita `--max-rework-attempts` do cadastro do projeto; ao esgotar, o Run de revisão fica `blocked` para decisão humana, sem esperar dentro do Run.

```sh
bun run sf -- run rework "$RUN_ID"
bun run sf -- run lineage "$RUN_ID"
bun run sf -- run lineage "$RUN_ID" --json
bun run sf -- run show "$RUN_ID"
```

`run rework` mostra o registro de Rework, a publicação e a linhagem. `run lineage` mostra os passos `review` → `rework` → próxima `review`, a tentativa, o limite e o uso. Consulte [`run rework`](../reference/cli.md#run-rework) e [`run lineage`](../reference/cli.md#run-lineage).

### 3. Acompanhe a Task Integration validation

Uma revisão aprovada agenda a Task Integration validation em worktree isolada contra a base atual. O avanço de `dev` também dispara nova validação e invalida provas anteriores.

```sh
bun run sf -- run validation "$RUN_ID"
bun run sf -- run validation "$RUN_ID" --json
bun run sf -- run proofs "$RUN_ID"
```

O critério de pronto é `validation` mostrar `valid` para o commit avaliado e a base observada. Um conflito aparece em `run validation` com `conflictFiles` e exige Rework ou nova execução. O comando `run validation` consulta o registro da validação; veja [Task Integration validation](../learn/context-and-recovery.md#task-integration-validation) para o conceito de validação vinculada à base.

### 4. Conceda o aceite

O aceite exige provas `delivery`, `verification` e Revisão independente aprovada atuais para o commit e a base observados. Consulte o estado antes de conceder.

```sh
bun run sf -- run proofs "$RUN_ID"
bun run sf -- run accept "$RUN_ID" --json
bun run sf -- run accept "$RUN_ID"
```

`run accept --json` mostra `allowed`, motivos, provas ausentes ou obsoletas, `requiredAction`, estado e auditoria de identidades, commit e evidências. Se a base avançou, a prova fica `stale` e a recusa pede `new-execution` ou `rework`; nesse caso, aguarde a nova validação ou trate o Rework. Consulte [`run accept`](../reference/cli.md#run-accept), [`run proofs`](../reference/cli.md#run-proofs) e [Modelo de aceite](../learn/delivery.md#modelo-de-aceite).

### 5. Autorize a integração em `dev`

A integração é uma Operação estruturada de autorização de integração. Exige Autonomia nível 3 ou superior na natureza `integration`, confirmação humana e Provas atuais `delivery`, `verification` e `validation`; Runs de escrita também exigem prova `review` independente aprovada atual. O merge acontece em clone temporário fora do checkout principal.

```sh
bun run sf -- run integrate "$RUN_ID" \
  --author operador \
  --reason "validação e revisão atuais" \
  --branch dev \
  --confirm \
  --json
```

`run integrate` imprime o commit integrado e o estado `delivery-integrated`. Abaixo do nível 3, ou sem as Provas atuais, a operação fica `blocked` com o impedimento auditado, sem tocar no remoto. Como a integração avança a base e invalida as Provas atuais, autorize a publicação do mesmo Run antes de integrar. Consulte [`run integrate`](../reference/cli.md#run-integrate) e [Entrega integrada](../learn/delivery.md#entrega-integrada).

A promoção de `dev` para `main` acontece fora da IntraCode; a IntraCode recusa a operação mesmo em nível 4 com confirmação.

```sh
bun run sf -- run promote "$RUN_ID" \
  --author operador \
  --reason "promoção manual fora da IntraCode" \
  --confirm \
  --json
```

Consulte [`run promote`](../reference/cli.md#run-promote).

### 6. Autorize a publicação em ambiente

A publicação em ambiente é distinta do aceite e da integração e não exige integração prévia. Exige Autonomia nível 4 na natureza `publication`, ambiente permitido em `allowedEnvironments` (o padrão é `staging`), confirmação e Provas atuais da Entrega aceita (`delivery`, `verification` e `review` aprovada).

```sh
bun run sf -- run publish "$RUN_ID" \
  --environment staging \
  --author release-operador \
  --reason "entrega aceita verificada" \
  --confirm \
  --json

bun run sf -- run show "$RUN_ID"
bun run sf -- decisions --project exemplo
```

A operação aceita persiste a Entrega publicada e é idempotente na repetição. Nível inferior, ambiente não autorizado ou prova ausente/obsoleta ficam bloqueados e auditados. Consulte [`run publish`](../reference/cli.md#run-publish) e [Entrega publicada](../learn/delivery.md#entrega-publicada).

## Resultado completo

O fluxo abaixo percorre revisão, validação, aceite, publicação e integração. A publicação é independente da integração e aparece antes de `run integrate` porque a integração avança a base e invalida as Provas atuais. Execute `run proofs` antes de cada autorização: o avanço da base invalida provas anteriores e exige nova validação ou Rework.

```sh
PROJECT=exemplo
RUN_ID=cole-o-id-do-run-de-escrita

bun run sf -- run show "$RUN_ID"
bun run sf -- run review "$RUN_ID" --json
bun run sf -- run rework "$RUN_ID"
bun run sf -- run lineage "$RUN_ID" --json
bun run sf -- runs --json

# Aguarde a Task Integration validation ficar valid para o commit avaliado.
bun run sf -- run validation "$RUN_ID" --json
bun run sf -- run proofs "$RUN_ID" --json

bun run sf -- run accept "$RUN_ID" --json

bun run sf -- run publish "$RUN_ID" \
  --environment staging \
  --author release-operador \
  --reason "entrega aceita verificada" \
  --confirm \
  --json

bun run sf -- run integrate "$RUN_ID" \
  --author operador \
  --reason "validação e revisão atuais" \
  --branch dev \
  --confirm \
  --json

# A promoção acontece fora da IntraCode; a IntraCode recusa e registra a operação bloqueada.
bun run sf -- run promote "$RUN_ID" \
  --author operador \
  --reason "promoção manual fora da IntraCode" \
  --confirm \
  --json

bun run sf -- run show "$RUN_ID"
bun run sf -- operations --project "$PROJECT" --json
```

<details>
<summary>Ver exemplo de provas e estado de aceite</summary>

`run proofs RUN_ID --json` devolve o estado de aceite, o estado de integração, o registro de publicação e as provas vinculadas à base:

```json
{
  "runId": "00000000-0000-0000-0000-000000000000",
  "projectId": "exemplo",
  "base": {
    "ref": "refs/remotes/origin/dev",
    "commit": "1111111111111111111111111111111111111111",
    "observedAt": "2026-12-19T12:00:00.000Z"
  },
  "proofs": [
    {
      "id": "proof-delivery",
      "runId": "00000000-0000-0000-0000-000000000000",
      "projectId": "exemplo",
      "kind": "delivery",
      "baseRef": "refs/remotes/origin/dev",
      "baseCommit": "1111111111111111111111111111111111111111",
      "evaluatedCommit": "2222222222222222222222222222222222222222"
    }
  ],
  "acceptance": {
    "allowed": true,
    "mode": "acceptance",
    "reasons": [],
    "requiredKinds": ["delivery", "verification", "review"],
    "missingKinds": [],
    "requiredAction": null,
    "state": "delivery-accepted",
    "stateLabel": "Entrega aceita"
  }
}
```

Os identificadores e hashes são ilustrativos. Os campos exatos de erro e de estado vêm da resposta da API e do `--json` da CLI.

</details>
