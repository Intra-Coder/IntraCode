# Acesso autenticado e exposição somente pela Tailnet

O Orchestrator confiava em quem alcançava o loopback, e o `runnerId` era uma declaração do cliente.
Runners em outras máquinas exigem uma identidade que não dependa do IP. Esta decisão executa a
evolução prevista no [ADR 0062](0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md).

## Decisão

**Exposição.** O padrão continua `127.0.0.1` sem autenticação. O bind aceita apenas loopback ou um
endereço Tailscale da máquina; `0.0.0.0`, LAN e IP público impedem o início. Qualquer exposição torna
a autenticação obrigatória e `FACTORY_AUTH=off` é recusado.

| Variável do Orchestrator | Efeito |
|---|---|
| `FACTORY_BIND_HOST` | Endereço de escuta (padrão `127.0.0.1`) |
| `FACTORY_ALLOWED_HOSTS` | Valores de `Host` aceitos além do loopback, como o nome MagicDNS |
| `FACTORY_TAILSCALE_OPERATORS` | Logins aceitos do cabeçalho `Tailscale-User-Login` do Serve |
| `FACTORY_AUTH` | `auto` (padrão), `required` ou `off` |

**Identidade.** Um token pertence a um Runner ou a um operador com uma superfície (`api`, `cli`,
`mcp`, `web`). Ele expira (24 h para Runner, 12 h para operador, no máximo 30 dias). A tabela
`access_tokens` guarda somente o hash SHA-256 do segredo de 256 bits.

**Autorização.** Um Runner só alcança as rotas de execução e precisa declarar o próprio `runnerId`
em toda escrita. Fencing, reservas e gates continuam decidindo depois disso. Para um operador, o
Orchestrator substitui `actor`, `surface` e `confirmation.by` pela identidade verificada. O token não
concede autonomia nem confirma uma operação.

**Ciclo do token.** Só o comando `bun run access`, que usa o banco no host do Orchestrator, emite e
revoga. Não há rota HTTP para emitir. O Runner troca o próprio token em
`POST /api/access/rotate` na metade da vida; o anterior vale mais cinco minutos. Revogar um token
revoga também os que foram trocados a partir dele.

**Clientes.** Runner, CLI e MCP usam `@software-factory/access`. Ele lê
`FACTORY_ACCESS_TOKEN_FILE` (modo 600) ou `FACTORY_ACCESS_TOKEN`, recusa URL remota sem credencial,
exige HTTPS fora da Tailnet e não segue redirecionamentos.

## Consequências

- Com `FACTORY_AUTH` obrigatório, somente `GET /health` responde sem credencial.
- Um token roubado de Runner não cria Trigger, não aceita entrega e não age por outro Runner. Ele
  permite ler Runs e agir pelo Runner comprometido até expirar ou ser revogado.
- O token não entra no ambiente do Harness nem dos comandos de verificação, e a redação reconhece o
  formato. Sem Sandbox, o Harness roda com o mesmo usuário do sistema e poderia ler o arquivo.
- Um processo local no host do Orchestrator pode forjar o cabeçalho do Serve. Use
  `FACTORY_TAILSCALE_OPERATORS` somente em um host que não execute um Runner.
- A IntraCode não altera ACLs nem Grants da Tailnet.
