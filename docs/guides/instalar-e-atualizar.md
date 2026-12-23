# Instalar, atualizar e voltar uma versão

Você instala o Orchestrator e o Runner como serviços do seu usuário, atualiza com o banco salvo antes e volta à versão anterior com um comando. A instalação fica em `~/.software-factory`, separada de qualquer checkout.

## Antes de começar

- Linux com systemd ou macOS, com Bun 1.4 e Git.
- No host do [Orchestrator](../learn/overview.md#orchestrator): PostgreSQL 18 com o banco `software_factory` criado e `pg_dump` da mesma versão.
- No host do [Runner](../learn/overview.md#runner): OpenCode 2 autenticado.
- Um checkout deste repositório, só para instalar a partir dele.

## Passos

### 1. Instale o Orchestrator

```sh
bun run release install --role orchestrator
```

O comando compila o commit atual, cria `~/.software-factory/orchestrator.env` com modo 600, registra o serviço e só termina quando `/health` responde com aquele commit. Use `--ref REF` para outro commit. Se o banco não estiver no endereço padrão, ajuste [`FACTORY_DATABASE_URL`](../reference/environment.md#FACTORY_DATABASE_URL) nesse arquivo e repita o comando.

### 2. Instale o Runner

Na mesma máquina ou em outra:

```sh
bun run release install --role runner
```

Em outra máquina, ajuste antes o endereço e o token em `~/.software-factory/runner.env`, como em [Expor o Orchestrator na Tailnet](expor-na-tailnet.md).

No Linux, permita que os serviços iniciem sem login:

```sh
loginctl enable-linger
```

### 3. Atualize

Atualize o checkout e repita o `install`. Atualize o Runner quando ele estiver ocioso: parar o serviço cancela o [Run](../learn/overview.md#run) em andamento.

Ao atualizar o Orchestrator, o banco é salvo antes em `~/.software-factory/backups`. Se o backup falhar, nada muda. Se a versão nova não iniciar em 45 segundos, a anterior volta sozinha e o comando termina com erro.

### 4. Volte à versão anterior

```sh
bun run release status
bun run release rollback --role orchestrator
```

O rollback troca só o código. O esquema do banco apenas cresce, e a versão anterior continua lendo os dados. Restaure um backup somente se os dados estiverem errados, com o Orchestrator parado; isso descarta tudo o que foi registrado depois dele.

## Docker Compose

Serve para PostgreSQL e Orchestrator em um host Linux. O Runner continua nativo, porque administra worktrees, processos e Sandboxes.

```sh
umask 077
cat > deploy/.env <<ENV
FACTORY_COMMIT=$(git rev-parse HEAD)
FACTORY_DB_PASSWORD=$(openssl rand -hex 24)
FACTORY_REPOSITORIES=$HOME/repos
FACTORY_UID=$(id -u)
FACTORY_GID=$(id -g)
ENV
docker compose -f deploy/compose.yaml up -d --build --wait
```

`FACTORY_REPOSITORIES` é o diretório com os checkouts dos projetos. Para atualizar, troque `FACTORY_COMMIT` e repita o `up`. Para voltar, informe o commit anterior e use `up -d --no-build`.

## Usar a IntraCode no próprio repositório

O projeto da IntraCode segue as regras de [Automanutenção](../learn/delivery.md#automanutencao). Além delas, um Run só começa com duas condições:

- o projeto tem [Orçamento](../learn/cost-and-metrics.md#orcamento) próprio;
- a IntraCode em uso está instalada, e não rodando do checkout que o Run vai mudar.

```sh
bun run sf -- project add --id intracode --name "IntraCode" \
  --repo-path "$HOME/repos/intracode" \
  --remote https://github.com/Intra-Coder/IntraCode \
  --base-branch dev --autonomy 3 --self-maintenance --max-attempt-cost-usd 1 \
  --allowed-models 'opencode-go/deepseek-v4.1-flash#low'
bun run sf -- budget set --scope project --id intracode --limit-usd 10
```

Sem [`maxAttemptCostUsd`](../learn/cost-and-metrics.md#orcamento), a primeira tentativa sem histórico reserva todo o saldo. Uma entrega aceita não muda a instalação. Uma pessoa a instala com `release install`.

**Se a IntraCode quebrar a si mesma:** `release rollback` não depende do Orchestrator. Corrija o código em um checkout, por um PR comum revisado por uma pessoa, e instale o commit corrigido.

## Conferir em uma máquina limpa

```sh
tools/release/smoke/run.sh
```

O roteiro usa Docker para criar uma máquina Ubuntu com systemd e PostgreSQL. Ele instala, conclui Runs, atualiza, recusa uma versão quebrada, volta e reinicia a máquina. O Harness é simulado.

A decisão e seus limites estão no [ADR 0093](../adr/0093-releases-instaladas-e-automanutencao.md).
