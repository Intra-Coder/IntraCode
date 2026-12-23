# Executar e depurar o piloto

Você executa a verificação hermética e o piloto real em PostgreSQL e worktree descartável. Ao final, diagnostica falhas por classificação e Taxonomia de Fallback, inspeciona capacidade e recuperação e cancela Operações pendentes com segurança.

## Antes de começar

- O clone tem o histórico completo. Em um clone raso, a prova de restauração é rejeitada.
- O host tem Bun 1.4, Git, `lsof`, `psql` e PostgreSQL local com permissão para criar bancos. As portas de `14310` a `15311` estão livres.
- Você entende [Falha de ambiente](../learn/decisions.md#falha-de-ambiente), [Falha funcional](../learn/decisions.md#falha-funcional), [Taxonomia de Fallback](../learn/decisions.md#taxonomia-de-fallback) e [Fallback](../learn/decisions.md#fallback).
- Você entende [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade), [Oferta](../learn/capacity.md#oferta), [Reserva de capacidade](../learn/capacity.md#reserva-de-capacidade), [Reserva de recurso compartilhado](../learn/capacity.md#reserva-de-recurso-compartilhado) e [Recuperação](../learn/context-and-recovery.md#recuperacao).
- Para operar o Orchestrator local depois do piloto, veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md).

## Passos

### 1. Execute a verificação hermética

```sh
bun install
bun run check
```

Para rodar o mesmo gate antes de cada push, ative uma vez por clone: `git config core.hooksPath .githooks`.

`bun run check` roda o typecheck, a checagem de fronteiras, a checagem de docs e os testes herméticos. Os testes do store e do Orchestrator precisam do PostgreSQL local. O critério de pronto é a saída terminar com sucesso, sem erros de typecheck nem testes falhando.

### 2. Execute o piloto real

O piloto sobe Orchestrator, Runner, PostgreSQL local e um remoto GitHub de fixture. Ele cria banco e clone temporários, substitui apenas o OpenCode por uma fixture e limpa os processos e bancos criados no `finally`.

```sh
bun run test:pilot
```

Os cenários rodam em cinco grupos, um a cada duas CPUs ao mesmo tempo e pelo menos dois quando há duas: `resources`, `capacity`, `review`, `decisions` e `proposals`. Cada grupo tem banco, portas e diretórios próprios, e o comando imprime o log completo de quem falhar. Para repetir só um grupo:

```sh
bun run test:pilot review
```

No GitHub Actions, o piloto roda depois do Fast Gate. Ele é pulado só quando o PR inteiro muda apenas `docs/**/*.md`, `docs/**/*.txt`, `README.md`, `PRD.md` ou `GLOSSARY.md`.

Se as portas padrão estiverem ocupadas, use portas isoladas:

```sh
FACTORY_PILOT_PORT=20000 bun run test:pilot
```

O critério de pronto é `PASS:` para cada grupo e `5/5 groups passed` no fim. O checkout principal do repositório e o clone consumidor devem permanecer intactos; nenhuma worktree descartável nem banco temporário do piloto deve sobrar. Em uma falha, o processo encerra com código diferente de zero e o log do cenário indica a asserção ou o timeout.

### 3. Classifique uma falha de Run

`run show` mostra a classificação determinística, as evidências, a causa de Fallback e a trilha do Run. A classificação lê apenas fatos estruturados do período do Run; texto do agente não é evidência.

```sh
RUN_ID=cole-o-id-do-run

bun run sf -- run show "$RUN_ID"
bun run sf -- run show "$RUN_ID" --json
bun run sf -- status
bun run sf -- status --json
bun run sf -- fallback taxonomy --json
bun run sf -- reliability-metrics --project exemplo --json
```

- `run show --json` expõe a classificação em [`RunFailureClassification`](../reference/core/failures-fallback.md#RunFailureClassification) e a causa de Fallback em [`FallbackClassification`](../reference/core/failures-fallback.md#FallbackClassification).
- `status` mostra a linha de falhas com `environmentFailures` e regressões funcionais separadas.
- `fallback taxonomy` mostra a taxonomia fechada e versionada em [`FallbackTaxonomy`](../reference/core/failures-fallback.md#FallbackTaxonomy).
- `reliability-metrics` separa regressões funcionais de incidentes de infraestrutura.

Uma falha de ambiente não incrementa regressão funcional. Uma causa `invalid-authorization` encerra sem Fallback. Consulte [`run show`](../reference/cli.md#run-show), [`status`](../reference/cli.md#status), [`fallback taxonomy`](../reference/cli.md#fallback-taxonomy) e [`metrics`](../reference/cli.md#metrics), que aceita `--definition reliability` e o alias `reliability-metrics`.

### 4. Inspecione admissão, fornecedores e recuperação

Quando um Run fica `blocked` ou sem Runner elegível, confira o motivo no Run e o estado dos componentes.

```sh
bun run sf -- status
bun run sf -- runners
bun run sf -- queues --project exemplo
bun run sf -- offers --run "$RUN_ID" --json
bun run sf -- capacity-reservations --run "$RUN_ID" --json
bun run sf -- reservations --run "$RUN_ID" --json
bun run sf -- reconciliation --json
```

Os motivos mais comuns aparecem no próprio `run show`: estágio `emergency` ou falta de capacidade, regime `paused` com `implementation-paused`, Orçamento esgotado, Cota esgotada, limites de manutenção ou falha de autorização. `reconciliation` mostra Runs órfãos, manifestos reportados e pendências de Oferta, Reservas e recursos compartilhados. Consulte [`offers`](../reference/cli.md#offers), [`capacity-reservations`](../reference/cli.md#capacity-reservations), [`reservations`](../reference/cli.md#reservations) e [`reconciliation`](../reference/cli.md#reconciliation).

Se um Runner estiver em `recovery`, verifique a Recuperação conforme [Configurar retenção e limpeza](configurar-retencao-e-limpeza.md) com `runner verify-recovery`.

### 5. Crie uma nova execução ou cancele uma Operação pendente

Um Run bloqueado termina. Para seguir depois de corrigir a causa, crie um novo Run com Retry ou Resposta humana; o Run bloqueado é preservado na linhagem.

```sh
bun run sf -- run retry "$RUN_ID" \
  --reason "repetir após ajuste de ambiente" \
  --author operador \
  --json

bun run sf -- run respond "$RUN_ID" \
  --reason "resposta do operador" \
  --content '{"decisao":"reduzir escopo","observacao":"revalidar testes"}' \
  --author operador \
  --json
```

Para descartar uma Operação estruturada pendente, sem aplicar o efeito, use `operation cancel` com motivo e confirmação. Para encerrar um Run em andamento, use [`run cancel`](../reference/cli.md#run-cancel).

```sh
bun run sf -- decisions --project exemplo --json
bun run sf -- operation cancel OPERATION_ID \
  --reason "operação pendente não deve mais executar" \
  --author operador \
  --confirm \
  --json
```

Consulte [`run retry`](../reference/cli.md#run-retry), [`run respond`](../reference/cli.md#run-respond) e [`operation cancel`](../reference/cli.md#operation-cancel). Veja [Retry](../learn/context-and-recovery.md#retry), [Resposta humana](../learn/context-and-recovery.md#resposta-humana), [Operação estruturada](../learn/delivery.md#operacao-estruturada) e [Central de decisões](../learn/delivery.md#central-de-decisoes).

### 6. Confirme que o ambiente ficou limpo

```sh
git -C /caminho/absoluto/para/exemplo worktree list
git -C /caminho/absoluto/para/exemplo status --short
```

O checkout principal consumidor deve permanecer limpo. Worktrees descartáveis devem ter sido removidas. Se houver trabalho preservado, ele fica na área de recuperação fora do checkout e aparece nas pendências do Runner; não remova manualmente antes de conferir as provas de persistência e restauração.

## Resultado completo

```sh
bun install
bun run check

# Execute o piloto; use portas isoladas se as padrão estiverem ocupadas.
bun run test:pilot

# Diagnostique um Run real do projeto local.
RUN_ID=cole-o-id-do-run
bun run sf -- run show "$RUN_ID" --json
bun run sf -- status --json
bun run sf -- fallback taxonomy --json
bun run sf -- reliability-metrics --project exemplo --json
bun run sf -- queues --project exemplo
bun run sf -- offers --run "$RUN_ID" --json
bun run sf -- capacity-reservations --run "$RUN_ID" --json
bun run sf -- reservations --run "$RUN_ID" --json
bun run sf -- reconciliation --json
bun run sf -- decisions --project exemplo --json

# Depois de corrigir a causa, crie um novo Run ou cancele uma Operação pendente.
bun run sf -- run retry "$RUN_ID" --reason "repetir após ajuste" --author operador --json
bun run sf -- operation cancel OPERATION_ID --reason "operação pendente" --author operador --confirm --json

git -C /caminho/absoluto/para/exemplo worktree list
git -C /caminho/absoluto/para/exemplo status --short
```

<details>
<summary>Ver como ler uma linha de falha do status</summary>

O `status` imprime a separação entre falhas de ambiente e regressões funcionais. O texto exato varia com os dados do projeto.

```text
Falhas: total=2 · ambiente=1 · cota=0 · harness=1 · autorização=0 · funcionais=0 · regressões funcionais=0 · retryáveis=2
```

No `run show`, confira `failure.category`, `failure.cause`, `failure.evidence`, `failure.functionalRegression`, `failure.retryable` e a causa de Fallback. Se a categoria for `environment`, a falha não conta como regressão funcional.

</details>
