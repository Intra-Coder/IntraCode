# Guardar segredos no cofre

Use este guia para dar a um Run uma conta de teste ou uma integração sem mostrar a credencial a ele. Leia antes o que é o [Cofre](../learn/vault.md#cofre).

## 1. Crie a chave mestra

Na máquina do Orchestrator, fora do repositório e do banco:

```sh
export FACTORY_VAULT_KEY_FILE=~/.software-factory/vault/keys
export FACTORY_VAULT_SOCKET=~/.software-factory/vault/vault.sock
bun run vault keygen
```

Guarde uma cópia do arquivo fora da máquina. **Sem ele, todos os valores se perdem.**

## 2. Inicie o Broker e o Orchestrator

O Orchestrator só abre o cofre quando sabe quem fala com ele, então exija autenticação:

```sh
bun run vault
```

```sh
FACTORY_AUTH=required bun run orchestrator:dev
```

O Broker mostra a impressão da chave ao iniciar. `bun run sf -- vault list` precisa mostrar a mesma.

## 3. Cadastre

O valor vem do terminal sem eco, da entrada padrão ou de um arquivo. Nunca é um argumento, que ficaria no histórico do shell.

Uma caixa de e-mail de teste ([Mailpit](https://github.com/axllent/mailpit)):

```sh
bun run sf -- vault add caixa --project loja --environment test --kind credential --username qa --integration mailpit --origin http://127.0.0.1:8025
```

Uma chave de teste do Stripe. Fora de `production`, o cofre recusa uma chave que não seja de teste:

```sh
bun run sf -- vault add stripe --project loja --environment test --kind api-key --integration stripe --origin https://api.stripe.com
```

| `--integration` | `--kind` | `--origin` |
| --- | --- | --- |
| `mailpit`, `webhook-tester` | `credential` | onde você instalou |
| `asaas` | `api-key` | `https://api-sandbox.asaas.com`; em produção, `https://api.asaas.com` |
| `stripe` | `api-key` | `https://api.stripe.com` |
| `sentry` | `api-key` | `https://us.sentry.io`, `https://de.sentry.io` ou o seu servidor |
| `cloudflare` | `api-key` | `https://api.cloudflare.com` |
| `hostinger` | `api-key` | `https://developers.hostinger.com` |
| `homemade` | `api-key` | `https://api.homemade.dev` |
| `instabox` | `api-key` | `https://api.instabox.sh` |

O [Webhook Tester](https://github.com/tarampampam/webhook-tester) não tem senha. Fora de `localhost`, ponha um proxy que exija usuário e senha em `/api` e deixe o resto aberto, porque é ali que a aplicação entrega. Sem proxy, informe qualquer usuário e senha.

Uma conta para o navegador. `worktree:` é a aplicação que o Run sobe, cuja porta muda a cada vez:

```sh
bun run sf -- vault add comprador --project loja --environment test --kind credential --username ana --origin worktree:
```

| `--kind` | O que informar |
| --- | --- |
| `credential` | `--username` e a senha |
| `api-key` | a chave, sempre com `--integration` |
| `cookies` | JSON com `[{"name": "...", "value": "..."}]` |
| `totp` | a semente em Base32; o Run recebe só o código do momento |
| `certificate` | `--file certificado.pfx` e a senha do arquivo |

Para dar valores à aplicação e ao seed do projeto, veja [preencher variáveis, contas de teste e configurações](preencher-variaveis-e-configuracoes.md).

## 4. Conceda

```sh
bun run sf -- vault grant caixa --project loja --environment test --actions mailpit.search,mailpit.read --task explore --days 7 --reason "conferir o cadastro" --confirm
```

Para o navegador, a ação é `browser`. `bun run sf -- vault catalog` lista as outras. Use `--run RUN_ID` no lugar de `--task` se o Run veio do GitHub ou se a ação gera custo, expõe algo ou destrói dados fora de teste. Conceda antes de o Run começar: o agente recebe a lista de ações no início.

## 5. Acompanhe, troque e encerre

```sh
bun run sf -- vault uses --project loja
bun run sf -- vault replace comprador --project loja --environment test --username ana
bun run sf -- vault revoke GRANT_ID --project loja --reason "terminou"
bun run sf -- vault retire caixa --project loja --environment test --reason "conta encerrada" --confirm
```

Revogar vale no próximo uso, mesmo com o Run em andamento. Para trocar a chave mestra, rode `bun run vault keygen` de novo, reinicie o Broker e rode `bun run sf -- vault rekey`. Depois apague a última linha do arquivo.

## Confira

Com o Chromium e o binário do Mailpit na máquina:

```sh
FACTORY_CHROMIUM=/caminho/chromium FACTORY_PILOT_MAILPIT=/caminho/mailpit bun run test:pilot vault
```

Um Run lê um e-mail real e entra em uma aplicação que mostra a senha na tela. O roteiro procura os segredos no banco, nos logs, nos processos, nos artefatos e na entrega, e falha se achar algum.
