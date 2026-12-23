# Configurar o projeto consumidor

Você cadastra o projeto consumidor com Autonomia, modelos permitidos e perfis de Runner. Ao final, o Orchestrator seleciona Runs apenas entre Runners elegíveis para a política e a Task.

## Antes de começar

- O Orchestrator e pelo menos um Runner estão no ar. Veja o [quick start local](../quick-starts/local.md) para subir a pilha. O [Orchestrator](../learn/overview.md#orchestrator) é a autoridade persistente; o [Runner](../learn/overview.md#runner) executa cada [Task](../learn/overview.md#task) em um [Run](../learn/overview.md#run).
- Você entende [Autonomia](../learn/delivery.md#autonomia) e [Decisão de política](../learn/delivery.md#decisao-de-politica). Os níveis permitidos são `0` a `4`, definidos em [`AutonomyLevel`](../reference/core/policy-delivery.md#AutonomyLevel); as naturezas vêm de [`ChangeNature`](../reference/core/policy-delivery.md#ChangeNature).
- Você entende [Seleção de Runner](../learn/capacity.md#selecao-de-runner) e [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade).
- A CLI usa [`FACTORY_ORCHESTRATOR_URL`](../reference/environment.md#FACTORY_ORCHESTRATOR_URL) para falar com o Orchestrator. O padrão é `http://127.0.0.1:4310`.

## Passos

### 1. Declare um perfil de Runner

Cadastre o perfil com as Tasks, margens e concorrência da máquina. O processo do Runner usa o mesmo `id` e `profile` ao iniciar por `FACTORY_RUNNER_ID` e `FACTORY_RUNNER_PROFILE`.

```sh
bun run sf -- runner register \
  --id dev-local \
  --name "Máquina local" \
  --kind personal \
  --profile local-dev \
  --tasks explore,implement,automated-review,rework,integration-validation,retro,ratchet \
  --max-concurrent-runs 2 \
  --min-free-disk-mb 10240 \
  --min-free-memory-mb 2048
```

O cadastro aceita `personal`, `dedicated` ou `temporary` em `--kind`. Use `--unmeasured` para declarar sinais que o host não mede; um sinal obrigatório não medido (`cpu`, `load`, `memory` ou `disk`) eleva o estágio a `critical` e recusa a admissão com motivo `signal not measured`. Veja [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade) e [`runner register`](../reference/cli.md#runner-register) para todas as margens.

### 2. Cadastre o projeto consumidor

O cadastro define a branch base, o teto de Autonomia, os modelos permitidos, os perfis de Runner aceitos e os limites operacionais. Troque caminhos, remoto e modelos pelos valores do seu ambiente.

```sh
bun run sf -- project add \
  --id exemplo \
  --name Exemplo \
  --repo-path /caminho/absoluto/para/exemplo \
  --remote https://github.com/sua-org/exemplo \
  --base-branch dev \
  --autonomy 2 \
  --autonomy-by-branch 'main=0' \
  --autonomy-by-change-nature 'read=1,write=2,control=2' \
  --allowed-models 'opencode-go/deepseek-v4.1-flash-fast#low,opencode-go/deepseek-v4.1-flash#low' \
  --allowed-branches dev \
  --allowed-change-natures read,write,control \
  --allowed-runner-kinds personal \
  --allowed-runner-profiles local-dev \
  --preferred-runner-profiles local-dev \
  --max-concurrent-runs 2 \
  --max-attempts 2 \
  --max-attempt-cost-usd 0.50 \
  --max-rework-attempts 2 \
  --allowed-environments staging \
  --review-queue-threshold 6 \
  --implementation-pause-mode auto \
  --privacy standard \
  --min-quality medium
```

Overrides de branch e de natureza só restringem o teto do projeto; nunca concedem mais autoridade. Para permitir integração em `dev` e publicação, eleve `--autonomy` para `3` ou `4` e mantenha os overrides compatíveis. Veja [`project add`](../reference/cli.md#project-add) para a lista completa de flags.

### 3. Confira o cadastro

`project add` substitui a política inteira do projeto quando o mesmo `id` é enviado de novo. Revise o projeto antes de repetir o comando.

```sh
bun run sf -- projects
bun run sf -- runners
```

`projects` imprime os projetos em JSON. `runners` mostra perfil, saúde do heartbeat, estágio de capacidade, margens, limitações e pendências de cada Runner. Consulte [`projects`](../reference/cli.md#projects) e [`runners`](../reference/cli.md#runners).

### 4. Valide a seleção com um Run de leitura

Crie um Run de leitura e acompanhe a seleção. O `run show` mostra o Runner escolhido, o motivo da recusa quando não há Runner elegível e as estimativas de admissão.

```sh
bun run sf -- run create \
  --project exemplo \
  --task explore \
  --ticket PROJ-1 \
  --model-tier economy \
  --prompt "Descreva a estrutura do repositório."

bun run sf -- run wait RUN_ID
bun run sf -- run show RUN_ID
```

Substitua `RUN_ID` pelo identificador retornado por `run create`. O critério de pronto é o Run terminar `succeeded` e aparecer a seleção do Runner em `run show`. Se o Run ficar `blocked`, confira o motivo no próprio `run show` e o estágio do Runner em `runners`.

## Resultado completo

O fluxo completo cadastra o perfil, cadastra o projeto com Autonomia e modelos, confere os cadastros e executa um Run de leitura.

```sh
bun run sf -- runner register \
  --id dev-local \
  --name "Máquina local" \
  --kind personal \
  --profile local-dev \
  --tasks explore,implement,automated-review,rework,integration-validation,retro,ratchet \
  --max-concurrent-runs 2 \
  --min-free-disk-mb 10240 \
  --min-free-memory-mb 2048

bun run sf -- project add \
  --id exemplo \
  --name Exemplo \
  --repo-path /caminho/absoluto/para/exemplo \
  --remote https://github.com/sua-org/exemplo \
  --base-branch dev \
  --autonomy 2 \
  --autonomy-by-branch 'main=0' \
  --autonomy-by-change-nature 'read=1,write=2,control=2' \
  --allowed-models 'opencode-go/deepseek-v4.1-flash-fast#low,opencode-go/deepseek-v4.1-flash#low' \
  --allowed-branches dev \
  --allowed-change-natures read,write,control \
  --allowed-runner-kinds personal \
  --allowed-runner-profiles local-dev \
  --preferred-runner-profiles local-dev \
  --max-concurrent-runs 2 \
  --max-attempts 2 \
  --max-attempt-cost-usd 0.50 \
  --max-rework-attempts 2 \
  --allowed-environments staging \
  --review-queue-threshold 6 \
  --implementation-pause-mode auto \
  --privacy standard \
  --min-quality medium

bun run sf -- projects
bun run sf -- runners

bun run sf -- run create \
  --project exemplo \
  --task explore \
  --ticket PROJ-1 \
  --model-tier economy \
  --prompt "Descreva a estrutura do repositório."

bun run sf -- run wait RUN_ID
bun run sf -- run show RUN_ID
```

Troque `RUN_ID` pelo identificador retornado.

<details>
<summary>Ver saída esperada de runners e run show</summary>

O formato exato varia com o host e com o Run. As linhas relevantes são:

```text
Runner Máquina local [dev-local] · perfil local-dev (personal) · saúde healthy · estágio normal · concorrência efetiva 2 · ...
  Limitações: nenhuma
  Pendências: 0 (0 próprios, 0 desconhecidos) · 0 B · mais antigo 0s
  Reservas de capacidade: 0 em aberto (pendentes/ativas)
```

```text
id:         <RUN_ID>
status:     succeeded
task:       explore
selection:  dev-local (local-dev) · fit 1 · headroom 0
```

</details>
