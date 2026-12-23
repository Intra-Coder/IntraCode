# Expor o Orchestrator na Tailnet

Você conecta Runners, CLI e painel de outras máquinas da Tailnet ao Orchestrator, com um token por identidade. O Orchestrator continua fora da internet pública.

## Antes de começar

- O [Orchestrator](../learn/overview.md#orchestrator) funciona em loopback no host escolhido.
- As máquinas estão na mesma Tailnet e o HTTPS da Tailnet está habilitado.
- As ACLs atuais já permitem a conexão. A IntraCode não altera ACLs nem Grants.

## Passos

### 1. Publique com o Tailscale Serve

O Orchestrator permanece em `127.0.0.1` e o Serve termina o HTTPS:

```sh
tailscale serve --bg 4310
tailscale serve status
```

Use o nome exibido no ambiente do Orchestrator e reinicie-o:

```sh
export FACTORY_ALLOWED_HOSTS=factory.example.ts.net
```

A partir daí, toda requisição precisa de credencial, inclusive as locais. Só `GET /health` responde sem ela. Para usar o painel com o login da Tailnet, informe também [`FACTORY_TAILSCALE_OPERATORS`](../reference/environment.md#FACTORY_TAILSCALE_OPERATORS); não faça isso em um host que também executa um [Runner](../learn/overview.md#runner).

Sem o Serve, escute direto no endereço Tailscale da máquina com [`FACTORY_BIND_HOST`](../reference/environment.md#FACTORY_BIND_HOST).

### 2. Emita um token por identidade

No host do Orchestrator:

```sh
umask 077
bun run --silent access issue --runner mac-1 > mac-1.token
bun run --silent access issue --operator alice --surface cli > alice.token
```

O segredo aparece uma vez. Leve o arquivo à outra máquina por um canal cifrado, como `tailscale file cp`, e apague a cópia.

### 3. Configure o cliente

```sh
chmod 600 "$HOME/.software-factory/token"
export FACTORY_ORCHESTRATOR_URL=https://factory.example.ts.net
export FACTORY_ACCESS_TOKEN_FILE="$HOME/.software-factory/token"
export FACTORY_RUNNER_ID=mac-1
```

`FACTORY_RUNNER_ID` precisa ser igual ao identificador do token. O Runner troca o próprio arquivo na metade da validade. Cada processo que troca tokens precisa do seu próprio arquivo.

### 4. Confira e revogue

```sh
bun run access list
bun run access revoke TOKEN_ID
```

Revogar também invalida os tokens trocados a partir dele.

## Problemas comuns

| Resposta | Causa |
|---|---|
| `local JSON clients only` | O `Host` não está em `FACTORY_ALLOWED_HOSTS` |
| `401` com `expired-token` | O processo ficou parado além da validade; emita outro token |
| `403` com `other-runner` | `FACTORY_RUNNER_ID` difere do identificador do token |
| `403` com `route-not-allowed` | Um token de Runner tentou uma operação humana |

A decisão e seus limites estão no [ADR 0080](../adr/0080-acesso-autenticado-pela-tailnet.md).
