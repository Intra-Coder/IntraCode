# Ambiente e configuração

As variáveis abaixo vêm do ambiente do processo. O arquivo `.env.example` na raiz reúne valores típicos e pode ser copiado para `.env`; o Bun carrega `.env` ao executar os processos do repositório. Cada entrada informa nome, padrão, exemplo, efeito e onde a variável é lida; variáveis usadas apenas por testes ou pilotos estão identificadas na descrição.

Por padrão, o Orchestrator escuta em `127.0.0.1` e confia nos processos locais. Fora do loopback, toda requisição precisa de um token ou da identidade do Tailscale Serve; veja [expor na Tailnet](../guides/expor-na-tailnet.md). Use host e projeto confiáveis e mantenha tokens e credenciais apenas no ambiente, nunca em eventos, artefatos ou logs. Veja [Orchestrator](../learn/overview.md#orchestrator), [Runner](../learn/overview.md#runner), [Superfície MCP](../learn/delivery.md#superficie-mcp) e o guia de [configuração do projeto consumidor](../guides/configurar-projeto-consumidor.md).

## <a id="FACTORY_ACCESS_TOKEN"></a>FACTORY_ACCESS_TOKEN

```text
FACTORY_ACCESS_TOKEN
padrão: sem padrão
exemplo: sft_…
```

Token enviado por Runner, CLI e Superfície MCP. Não é trocado automaticamente; prefira `FACTORY_ACCESS_TOKEN_FILE`.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_ACCESS_TOKEN_FILE"></a>FACTORY_ACCESS_TOKEN_FILE

```text
FACTORY_ACCESS_TOKEN_FILE
padrão: sem padrão
exemplo: /home/factory/.software-factory/token
```

Arquivo com o token, legível somente pelo dono. Tem precedência sobre `FACTORY_ACCESS_TOKEN`. O Runner troca o conteúdo na metade da validade.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_ALLOWED_HOSTS"></a>FACTORY_ALLOWED_HOSTS

```text
FACTORY_ALLOWED_HOSTS
padrão: sem padrão
exemplo: factory.example.ts.net
```

Lista separada por vírgulas de valores de `Host` aceitos pelo Orchestrator além do loopback. Torna a autenticação obrigatória.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_AUTH"></a>FACTORY_AUTH

```text
FACTORY_AUTH
padrão: auto
exemplo: required
```

`auto` exige autenticação quando há exposição fora do loopback, `required` exige sempre e `off` só é aceito no loopback.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_BASE_CHECK_CACHE_MS"></a>FACTORY_BASE_CHECK_CACHE_MS

```text
FACTORY_BASE_CHECK_CACHE_MS
padrão: 1000
exemplo: 1000
```

Intervalo mínimo em milissegundos entre observações da Base do projeto por projeto no Orchestrator. Valor inteiro não negativo; zero desliga o cache e valores inválidos usam 1000.

**Learn:** [Base do projeto](../learn/context-and-recovery.md#base-do-projeto)

## <a id="FACTORY_BIND_HOST"></a>FACTORY_BIND_HOST

```text
FACTORY_BIND_HOST
padrão: 127.0.0.1
exemplo: 100.100.1.2
```

Endereço de escuta do Orchestrator. Aceita loopback ou endereço Tailscale; qualquer outro impede o início.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_BROWSE"></a>FACTORY_BROWSE

```text
FACTORY_BROWSE
padrão: definida pelo Runner por Run
exemplo: {"origins":[],"serve":{...},"worktree":"..."}
```

Escopo do navegador do Run, entregue ao servidor de navegação. Não é configuração do operador.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="FACTORY_BROWSE_COMMAND"></a>FACTORY_BROWSE_COMMAND

```text
FACTORY_BROWSE_COMMAND
padrão: o servidor deste repositório, no host
exemplo: factory-browse
```

Comando que inicia o servidor de navegação. Obrigatório com `FACTORY_SANDBOX=docker`, porque a imagem precisa trazê-lo; sem ele, o Run segue sem navegador. Lida pelo Runner.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="FACTORY_CACHE_BUDGETS_MB"></a>FACTORY_CACHE_BUDGETS_MB

```text
FACTORY_CACHE_BUDGETS_MB
padrão: sem padrão
exemplo: {"exemplo":512}
```

Objeto JSON com orçamento de cache em MiB por projeto no Runner, sobrepondo o orçamento global. Entrada inválida ou vazia é ignorada.

**Learn:** [Orçamento de cache](../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="FACTORY_CACHE_BUDGET_MB"></a>FACTORY_CACHE_BUDGET_MB

```text
FACTORY_CACHE_BUDGET_MB
padrão: 1024
exemplo: 1024
```

Orçamento de cache em MiB por Runner no cálculo de excedente da Limpeza. Número não negativo; inválido usa o padrão de 1024 MiB.

**Learn:** [Orçamento de cache](../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="FACTORY_CHROMIUM"></a>FACTORY_CHROMIUM

```text
FACTORY_CHROMIUM
padrão: o Chromium instalado pelo Playwright
exemplo: /usr/bin/chromium
```

Executável do Chromium usado na navegação e nos testes do painel. Lida pelo Runner.

**Learn:** [Navegador do Run](../learn/visual-evidence.md#navegador-do-run)

## <a id="FACTORY_CLEANUP_DISK_PRESSURE_MB"></a>FACTORY_CLEANUP_DISK_PRESSURE_MB

```text
FACTORY_CLEANUP_DISK_PRESSURE_MB
padrão: 8192
exemplo: 8192
```

Limiar de disco livre em MiB abaixo do qual o Runner considera pressão de disco para a Limpeza. Número não negativo; inválido usa 8192 MiB.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_CLEANUP_INTERVAL_MS"></a>FACTORY_CLEANUP_INTERVAL_MS

```text
FACTORY_CLEANUP_INTERVAL_MS
padrão: 60000
exemplo: 60000
```

Intervalo em milissegundos da varredura periódica de Limpeza no Runner. Valor positivo; inválido usa 60000 ms.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_COMMENT_MARKER"></a>FACTORY_COMMENT_MARKER

```text
FACTORY_COMMENT_MARKER
padrão: valor fixo "<!-- software-factory:"
exemplo: const FACTORY_COMMENT_MARKER = "<!-- software-factory:";
```

Não é variável de ambiente. É a constante exportada em packages/github/lib/identity.ts usada como marcador dos comentários gerados pela IntraCode no GitHub; o polling ignora esses comentários na leitura de comandos e os reconhece como comentários de bloqueio. Valor fixo, não configurável por ambiente.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="FACTORY_DATABASE_TIMEOUT_MS"></a>FACTORY_DATABASE_TIMEOUT_MS

```text
FACTORY_DATABASE_TIMEOUT_MS
padrão: 5000
exemplo: 5000
```

Timeout em milissegundos dos comandos psql executados pelo adapter PostgreSQL local do Runner. Valor positivo; inválido usa 5000 ms.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_DATABASE_URL"></a>FACTORY_DATABASE_URL

```text
FACTORY_DATABASE_URL
padrão: Orchestrator: postgres:///software_factory?host=/tmp; Runner: sem padrão
exemplo: postgres:///software_factory?host=/tmp
```

Conexão PostgreSQL usada pelo Orchestrator para persistência e pelo adapter local do Runner para catálogo, sessões e bancos temporários. O Runner não aplica padrão e fica com o adapter indisponível quando a variável está ausente.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS"></a>FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS

```text
FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS
padrão: 5000
exemplo: 5000
```

Tempo máximo em milissegundos de uma chamada do Modelo de decisão durante a ativação no Orchestrator. Valor limitado entre 1 e 600000 ms; inválido usa 5000 ms.

**Learn:** [Ativação de Modelo de decisão](../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="FACTORY_DECISION_MODEL_API_KEY"></a>FACTORY_DECISION_MODEL_API_KEY

```text
FACTORY_DECISION_MODEL_API_KEY
padrão: sem padrão
exemplo: sua-chave
```

Credencial genérica para provedores de Modelo de decisão diferentes de fixture, tentada antes das chaves específicas do provedor. Lida pela configuração de @software-factory/decisions no Orchestrator; enviada apenas em cabeçalho HTTP e tratada como segredo na redação.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_DECISION_MODEL_BASE_URL"></a>FACTORY_DECISION_MODEL_BASE_URL

```text
FACTORY_DECISION_MODEL_BASE_URL
padrão: sem padrão (usa a URL específica do provedor ou o padrão do provedor)
exemplo: https://api.openai.com/v1
```

URL base genérica do endpoint de Modelo de decisão, tentada antes das URLs específicas do provedor. Lida pela configuração de @software-factory/decisions no Orchestrator; precisa ser URL http ou https sem credenciais.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_DECISION_MODEL_COST_PER_CALL_USD"></a>FACTORY_DECISION_MODEL_COST_PER_CALL_USD

```text
FACTORY_DECISION_MODEL_COST_PER_CALL_USD
padrão: sem padrão
exemplo: 0.0025
```

Custo por chamada em USD usado nas Avaliações históricas quando o adapter do Modelo de decisão não reporta custo próprio. Precisa ser número não negativo; lido pelo Orchestrator e pelo factory de @software-factory/decisions.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="FACTORY_DECISION_MODEL_FIXTURE_ALTERNATIVE"></a>FACTORY_DECISION_MODEL_FIXTURE_ALTERNATIVE

```text
FACTORY_DECISION_MODEL_FIXTURE_ALTERNATIVE
padrão: primeira alternativa da Definição de Modelo de decisão
exemplo: medium
```

Alternativa recomendada pelo adapter fixture quando nenhum gatilho de falha é solicitado no ticket. Lida pelo seletor de fixture do Orchestrator.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="FACTORY_DECISION_MODEL_FIXTURE_CONFIDENCE"></a>FACTORY_DECISION_MODEL_FIXTURE_CONFIDENCE

```text
FACTORY_DECISION_MODEL_FIXTURE_CONFIDENCE
padrão: 0.8
exemplo: 0.8
```

Confiança numérica entre 0 e 1 retornada pelo adapter fixture; valor fora do intervalo usa 0.8. Lida pelo seletor de fixture do Orchestrator.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="FACTORY_DECISION_MODEL_FIXTURE_COST_AMOUNT"></a>FACTORY_DECISION_MODEL_FIXTURE_COST_AMOUNT

```text
FACTORY_DECISION_MODEL_FIXTURE_COST_AMOUNT
padrão: sem padrão
exemplo: 0.002
```

Valor de custo reportado pelo adapter fixture, combinado com a moeda de custo do fixture. Lido pelo runtime de observação do Orchestrator.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="FACTORY_DECISION_MODEL_FIXTURE_COST_CURRENCY"></a>FACTORY_DECISION_MODEL_FIXTURE_COST_CURRENCY

```text
FACTORY_DECISION_MODEL_FIXTURE_COST_CURRENCY
padrão: USD
exemplo: USD
```

Moeda do custo reportado pelo adapter fixture quando o valor de custo do fixture é definido. Lido pelo runtime de observação do Orchestrator.

**Learn:** [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="FACTORY_DECISION_MODEL_FIXTURE_DELAY_MS"></a>FACTORY_DECISION_MODEL_FIXTURE_DELAY_MS

```text
FACTORY_DECISION_MODEL_FIXTURE_DELAY_MS
padrão: 0
exemplo: 0
```

Atraso em milissegundos simulado pelo adapter fixture antes de responder; valores positivos são limitados a 10000 ms e não positivos viram 0. Lido pelo seletor de fixture do Orchestrator.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="FACTORY_DECISION_MODEL_FIXTURE_JUSTIFICATION"></a>FACTORY_DECISION_MODEL_FIXTURE_JUSTIFICATION

```text
FACTORY_DECISION_MODEL_FIXTURE_JUSTIFICATION
padrão: Recomendação de fixture em Modo de observação.
exemplo: Recomendação de teste local
```

Justificativa curta retornada pelo adapter fixture. Lida pelo seletor de fixture do Orchestrator.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="FACTORY_DECISION_MODEL_ID"></a>FACTORY_DECISION_MODEL_ID

```text
FACTORY_DECISION_MODEL_ID
padrão: sem padrão (obrigatória quando o provedor é definido)
exemplo: fixture-decision-model
```

Identificador do Modelo de decisão usado pelo adapter configurado. Lido pela configuração de @software-factory/decisions no Orchestrator; precisa ser identificador válido junto com a versão.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS"></a>FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS

```text
FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS
padrão: 30000
exemplo: 30000
```

Tempo máximo em milissegundos de chamadas do Modelo de decisão no Modo de observação. Valor limitado entre 1 e 600000 ms; inválido usa 30000 ms.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="FACTORY_DECISION_MODEL_PROVIDER"></a>FACTORY_DECISION_MODEL_PROVIDER

```text
FACTORY_DECISION_MODEL_PROVIDER
padrão: vazio (somente regras determinísticas)
exemplo: fixture
```

Seleciona o adapter de Modelo de decisão: jev, openai-decisions, gemini-decisions ou fixture, com aliases aceitos como openai e gemini. Vazio opera somente com regras determinísticas; lido pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_DECISION_MODEL_TIMEOUT_MS"></a>FACTORY_DECISION_MODEL_TIMEOUT_MS

```text
FACTORY_DECISION_MODEL_TIMEOUT_MS
padrão: 30000
exemplo: 30000
```

Timeout em milissegundos das chamadas HTTP do adapter de Modelo de decisão. Inteiro entre 1 e 600000; lido pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_DECISION_MODEL_VERSION"></a>FACTORY_DECISION_MODEL_VERSION

```text
FACTORY_DECISION_MODEL_VERSION
padrão: sem padrão (obrigatória quando o provedor é definido)
exemplo: 2026-12-18.1
```

Versão do Modelo de decisão usado pelo adapter configurado. Lida pela configuração de @software-factory/decisions no Orchestrator; precisa ser identificador válido junto com o identificador.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_DEPENDENCY_PROBE_INTERVAL_MS"></a>FACTORY_DEPENDENCY_PROBE_INTERVAL_MS

```text
FACTORY_DEPENDENCY_PROBE_INTERVAL_MS
padrão: 1000
exemplo: 1000
```

Tempo em milissegundos que o Runner reutiliza o resultado da sondagem de dependências (git, opencode e PostgreSQL configurado). Valor não negativo; zero força nova sondagem a cada leitura; inválido usa 1000 ms.

**Learn:** [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade)

## <a id="FACTORY_GEMINI_API_KEY"></a>FACTORY_GEMINI_API_KEY

```text
FACTORY_GEMINI_API_KEY
padrão: sem padrão
exemplo: sua-chave-gemini
```

Credencial alternativa específica do provedor gemini-decisions, usada quando a credencial genérica e a credencial primária do provedor não estão definidas. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_GEMINI_API_URL"></a>FACTORY_GEMINI_API_URL

```text
FACTORY_GEMINI_API_URL
padrão: https://generativelanguage.googleapis.com/v1beta quando nenhuma URL é definida
exemplo: https://generativelanguage.googleapis.com/v1beta
```

Terceira URL base alternativa para o provedor gemini-decisions, após a URL genérica e as URLs específicas anteriores. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_GEMINI_BASE_URL"></a>FACTORY_GEMINI_BASE_URL

```text
FACTORY_GEMINI_BASE_URL
padrão: https://generativelanguage.googleapis.com/v1beta quando nenhuma URL é definida
exemplo: https://generativelanguage.googleapis.com/v1beta
```

Segunda URL base alternativa para o provedor gemini-decisions, após a URL genérica e antes da URL de API. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_GEMINI_DECISIONS_API_KEY"></a>FACTORY_GEMINI_DECISIONS_API_KEY

```text
FACTORY_GEMINI_DECISIONS_API_KEY
padrão: sem padrão
exemplo: sua-chave-gemini
```

Credencial primária específica do provedor gemini-decisions. Lida pela configuração de @software-factory/decisions no Orchestrator e tratada como segredo.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_GEMINI_DECISIONS_BASE_URL"></a>FACTORY_GEMINI_DECISIONS_BASE_URL

```text
FACTORY_GEMINI_DECISIONS_BASE_URL
padrão: https://generativelanguage.googleapis.com/v1beta quando nenhuma URL é definida
exemplo: https://generativelanguage.googleapis.com/v1beta
```

URL base primária específica do provedor gemini-decisions, tentada antes das URLs alternativas. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_GEMINI_DECISION_MODEL_API_KEY"></a>FACTORY_GEMINI_DECISION_MODEL_API_KEY

```text
FACTORY_GEMINI_DECISION_MODEL_API_KEY
padrão: sem padrão
exemplo: sua-chave-gemini
```

Valor tratado como segredo conhecido pelo Orchestrator na redação de eventos, artefatos e erros de Modelo de decisão. Não participa da resolução do adapter em @software-factory/decisions, que usa a credencial específica do provedor ou a genérica.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_GITHUB_API_URL"></a>FACTORY_GITHUB_API_URL

```text
FACTORY_GITHUB_API_URL
padrão: https://api.github.com
exemplo: https://api.github.com
```

URL base da API HTTP do GitHub usada pelo Orchestrator e pelo publicador do Runner para polling, comentários e publicação. Alterada em testes para um stub local.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="FACTORY_GITHUB_POLL_MS"></a>FACTORY_GITHUB_POLL_MS

```text
FACTORY_GITHUB_POLL_MS
padrão: 0 (polling periódico desligado)
exemplo: 5000
```

Intervalo em milissegundos do polling periódico do GitHub no Orchestrator. Somente valores positivos ativam o timer; zero ou ausente desliga o polling de fundo e mantém o comando github poll sob demanda.

**Learn:** [Triggers do GitHub](../learn/queues-and-maintenance.md#triggers-github)

## <a id="FACTORY_GITHUB_TOKEN"></a>FACTORY_GITHUB_TOKEN

```text
FACTORY_GITHUB_TOKEN
padrão: sem padrão
exemplo: github_pat_...
```

Token de acesso à API do GitHub usado pelo Orchestrator e pelo Runner em polling, comentários, revisão e Publicação de código. Permanece apenas no ambiente, entra em cabeçalhos HTTP e é redigido de eventos, artefatos, logs e corpo do PR.

**Learn:** [Publicação de código](../learn/delivery.md#publicacao-de-codigo)

## <a id="FACTORY_HEARTBEAT_TTL_MS"></a>FACTORY_HEARTBEAT_TTL_MS

```text
FACTORY_HEARTBEAT_TTL_MS
padrão: 15000
exemplo: 15000
```

Validade em milissegundos do heartbeat de um Runner no Orchestrator. Valor positivo; inválido usa 15000 ms. Heartbeat vencido torna o Runner ausente para seleção e reconciliação.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="FACTORY_INTEGRATIONS"></a>FACTORY_INTEGRATIONS

```text
FACTORY_INTEGRATIONS
padrão: definida pelo Runner por Run
exemplo: {"socket":"/tmp/sf-run-x/gateway.sock","tools":[...]}
```

Ferramentas que as Concessões dão ao Run, entregues ao servidor de integrações. Não é configuração do operador.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="FACTORY_INTEGRATIONS_COMMAND"></a>FACTORY_INTEGRATIONS_COMMAND

```text
FACTORY_INTEGRATIONS_COMMAND
padrão: o servidor deste repositório, no host
exemplo: factory-integrations
```

Comando que inicia o servidor de integrações. Obrigatório com `FACTORY_SANDBOX=docker`, porque a imagem precisa trazê-lo; sem ele, o Run segue sem integrações. Lida pelo Runner.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="FACTORY_JEV_API_KEY"></a>FACTORY_JEV_API_KEY

```text
FACTORY_JEV_API_KEY
padrão: sem padrão
exemplo: sua-chave-jev
```

Credencial específica do provedor jev, tentada após a credencial genérica e antes da credencial alternativa do provedor. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_JEV_API_URL"></a>FACTORY_JEV_API_URL

```text
FACTORY_JEV_API_URL
padrão: https://api.jev.dev quando nenhuma URL é definida
exemplo: https://api.jev.dev
```

URL base alternativa do provedor jev, tentada após a URL genérica e a URL base do provedor. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_JEV_BASE_URL"></a>FACTORY_JEV_BASE_URL

```text
FACTORY_JEV_BASE_URL
padrão: https://api.jev.dev quando nenhuma URL é definida
exemplo: https://api.jev.dev
```

URL base específica do provedor jev, tentada após a URL genérica e antes da URL alternativa. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_JEV_DECISION_MODEL_API_KEY"></a>FACTORY_JEV_DECISION_MODEL_API_KEY

```text
FACTORY_JEV_DECISION_MODEL_API_KEY
padrão: sem padrão
exemplo: sua-chave-jev
```

Credencial alternativa específica do provedor jev, usada após a credencial específica principal. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_LOCK_PORT"></a>FACTORY_LOCK_PORT

```text
FACTORY_LOCK_PORT
padrão: 4311
exemplo: 4311
```

Porta loopback em 127.0.0.1 usada pelo Runner como trava local de instância única. Lida pelo processo do Runner ao iniciar.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_OFFER_TTL_MS"></a>FACTORY_OFFER_TTL_MS

```text
FACTORY_OFFER_TTL_MS
padrão: 10000
exemplo: 10000
```

Validade em milissegundos do lease de uma Oferta no Orchestrator. Valor positivo; inválido usa 10000 ms. Também define o intervalo máximo da varredura de expiração de Ofertas.

**Learn:** [Oferta](../learn/capacity.md#oferta)

## <a id="FACTORY_OPENAI_API_KEY"></a>FACTORY_OPENAI_API_KEY

```text
FACTORY_OPENAI_API_KEY
padrão: sem padrão
exemplo: sua-chave-openai
```

Credencial alternativa específica do provedor openai-decisions, usada após a credencial genérica e a credencial primária do provedor. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_OPENAI_API_URL"></a>FACTORY_OPENAI_API_URL

```text
FACTORY_OPENAI_API_URL
padrão: https://api.openai.com/v1 quando nenhuma URL é definida
exemplo: https://api.openai.com/v1
```

Terceira URL base alternativa do provedor openai-decisions, tentada após a URL genérica e as duas URLs anteriores. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_OPENAI_BASE_URL"></a>FACTORY_OPENAI_BASE_URL

```text
FACTORY_OPENAI_BASE_URL
padrão: https://api.openai.com/v1 quando nenhuma URL é definida
exemplo: https://api.openai.com/v1
```

Segunda URL base alternativa do provedor openai-decisions, tentada após a URL genérica e antes da URL de API. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_OPENAI_DECISIONS_API_KEY"></a>FACTORY_OPENAI_DECISIONS_API_KEY

```text
FACTORY_OPENAI_DECISIONS_API_KEY
padrão: sem padrão
exemplo: sua-chave-openai
```

Credencial primária específica do provedor openai-decisions. Lida pela configuração de @software-factory/decisions no Orchestrator e tratada como segredo.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_OPENAI_DECISIONS_BASE_URL"></a>FACTORY_OPENAI_DECISIONS_BASE_URL

```text
FACTORY_OPENAI_DECISIONS_BASE_URL
padrão: https://api.openai.com/v1 quando nenhuma URL é definida
exemplo: https://api.openai.com/v1
```

URL base primária específica do provedor openai-decisions, tentada antes das URLs alternativas. Lida pela configuração de @software-factory/decisions no Orchestrator.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="FACTORY_CONTEXT_BUDGET_TOKENS"></a>FACTORY_CONTEXT_BUDGET_TOKENS

```text
FACTORY_CONTEXT_BUDGET_TOKENS
padrão: 24000
exemplo: 40000
```

Tokens estimados que o Runner pode enviar ao Harness em uma tentativa. Lido pelo Runner ao iniciar.

**Learn:** [Orçamento de contexto](../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="FACTORY_OPENCODE_TIMEOUT_MS"></a>FACTORY_OPENCODE_TIMEOUT_MS

```text
FACTORY_OPENCODE_TIMEOUT_MS
padrão: 600000
exemplo: 600000
```

Timeout em milissegundos do processo opencode executado pelo Runner para cada tentativa do Harness. Lido pelo Runner ao iniciar o processo do Run.

**Learn:** [Harness](../learn/overview.md#harness)

## <a id="FACTORY_ORCHESTRATOR_URL"></a>FACTORY_ORCHESTRATOR_URL

```text
FACTORY_ORCHESTRATOR_URL
padrão: http://127.0.0.1:4310
exemplo: http://127.0.0.1:4310
```

URL base do Orchestrator usada pela CLI, pelo Runner, pela Superfície MCP e pelos links de inspeção gerados pelo próprio Orchestrator. Fora do loopback, Runner, CLI e MCP exigem um token; fora da Tailnet, também HTTPS. Credenciais na URL são recusadas.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="FACTORY_PILOT_LOCK_PORT"></a>FACTORY_PILOT_LOCK_PORT

```text
FACTORY_PILOT_LOCK_PORT
padrão: FACTORY_PILOT_PORT + 1
exemplo: 14311
```

Primeira porta de trava dos Runners do piloto; cada grupo soma 200. Usada apenas por apps/runner/src/pilot.ts; não é configuração de produção. Lida no ambiente montado pelo piloto.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_PILOT_LOG_DIR"></a>FACTORY_PILOT_LOG_DIR

```text
FACTORY_PILOT_LOG_DIR
padrão: sf-pilot-logs-PID no diretório temporário do sistema
exemplo: /tmp/piloto-logs
```

Pasta onde o piloto grava um log por grupo. Não é configuração de produção.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_PILOT_MAILPIT"></a>FACTORY_PILOT_MAILPIT

```text
FACTORY_PILOT_MAILPIT
padrão: sem padrão
exemplo: /usr/local/bin/mailpit
```

Binário do Mailpit para o grupo opcional `vault` do piloto.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="FACTORY_PILOT_PG_HOST"></a>FACTORY_PILOT_PG_HOST

```text
FACTORY_PILOT_PG_HOST
padrão: /tmp
exemplo: 127.0.0.1
```

Socket ou endereço do PostgreSQL usado pelo piloto. Aceita só `/tmp` e `127.0.0.1`. Não é configuração de produção.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="FACTORY_PILOT_PORT"></a>FACTORY_PILOT_PORT

```text
FACTORY_PILOT_PORT
padrão: 14310
exemplo: 14310
```

Primeira porta loopback do Orchestrator do piloto; cada grupo soma 200. Usada apenas por apps/runner/src/pilot.ts; não é configuração de produção. Lida no ambiente montado pelo piloto.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="FACTORY_PILOT_SANDBOX_BASE"></a>FACTORY_PILOT_SANDBOX_BASE

```text
FACTORY_PILOT_SANDBOX_BASE
padrão: alpine/git
exemplo: alpine/git
```

Imagem de base da Sandbox construída pelo grupo `sandbox` do piloto. Não é configuração de produção.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_POLL_MS"></a>FACTORY_POLL_MS

```text
FACTORY_POLL_MS
padrão: 2000
exemplo: 2000
```

Intervalo em milissegundos entre ciclos do loop principal do Runner e piso de 1000 ms para o cache do catálogo de inventário. Lido pelo Runner.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_PROGRESS_INTERVAL_MS"></a>FACTORY_PROGRESS_INTERVAL_MS

```text
FACTORY_PROGRESS_INTERVAL_MS
padrão: 1000
exemplo: 1000
```

Intervalo mínimo em milissegundos entre relatos de progresso do Runner que renovam Reservas de capacidade e reservas de recursos compartilhados. Valor não negativo; inválido usa 1000 ms.

**Learn:** [Reserva de capacidade](../learn/capacity.md#reserva-de-capacidade)

## <a id="FACTORY_PROVISION_RUN_DATABASE"></a>FACTORY_PROVISION_RUN_DATABASE

```text
FACTORY_PROVISION_RUN_DATABASE
padrão: 0 (desligado)
exemplo: 0
```

Quando definido como 1 ou true, o Runner contrata um banco PostgreSQL temporário por Run pelo adapter local, registra no manifesto e inclui o banco no ambiente do Harness. Qualquer outro valor mantém o provisionamento desligado.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_PSQL"></a>FACTORY_PSQL

```text
FACTORY_PSQL
padrão: psql
exemplo: psql
```

Nome ou caminho do executável psql usado pelo adapter PostgreSQL local do Runner. Lido ao criar o adapter e na sondagem de conexão.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_RATCHET_TICK_MS"></a>FACTORY_RATCHET_TICK_MS

```text
FACTORY_RATCHET_TICK_MS
padrão: 30000
exemplo: 30000
```

Intervalo em milissegundos do tick periódico do relógio da Task Ratchet no Orchestrator. Valor positivo com piso de 50 ms; inválido usa 30000 ms.

**Learn:** [Task Ratchet](../learn/queues-and-maintenance.md#task-ratchet)

## <a id="FACTORY_RECONCILE_MS"></a>FACTORY_RECONCILE_MS

```text
FACTORY_RECONCILE_MS
padrão: 30000
exemplo: 30000
```

Intervalo em milissegundos da reconciliação periódica do Orchestrator, incluindo Ofertas, Reservas, manifestos e acompanhamento da Base do projeto. Valor positivo com piso de 50 ms; inválido usa 30000 ms.

**Learn:** [Recuperação](../learn/context-and-recovery.md#recuperacao)

## <a id="FACTORY_RETENTION_INTERVAL_MS"></a>FACTORY_RETENTION_INTERVAL_MS

```text
FACTORY_RETENTION_INTERVAL_MS
padrão: o valor de FACTORY_CLEANUP_INTERVAL_MS
exemplo: 60000
```

Intervalo em milissegundos da varredura de Retenção de cópias e áreas de recuperação no Runner. Valor positivo; inválido usa o intervalo de Limpeza. No Orchestrator, a limpeza por retenção segue FACTORY_RECONCILE_MS.

**Learn:** [Retenção](../learn/retention.md#retencao)

## <a id="FACTORY_REVIEW_PUBLICATION_STALE_MS"></a>FACTORY_REVIEW_PUBLICATION_STALE_MS

```text
FACTORY_REVIEW_PUBLICATION_STALE_MS
padrão: 60000
exemplo: 60000
```

Tempo em milissegundos após o qual uma tentativa de publicação de comentário de Revisão automatizada é considerada obsoleta pelo Orchestrator. Valor não negativo; inválido usa 60000 ms.

**Learn:** [Revisão automatizada](../learn/delivery.md#revisao-automatizada)

## <a id="FACTORY_RUNNER_HOST"></a>FACTORY_RUNNER_HOST

```text
FACTORY_RUNNER_HOST
padrão: nome do host do sistema
exemplo: meu-host
```

Host do Runner registrado no Orchestrator e usado no escopo de recursos compartilhados por host. Lido pelo Runner no cadastro.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="FACTORY_RUNNER_ID"></a>FACTORY_RUNNER_ID

```text
FACTORY_RUNNER_ID
padrão: nome do host normalizado + -local
exemplo: seu-host-local
```

Identificador estável do Runner no Orchestrator. Lido pelo Runner no cadastro e usado em heartbeat, Ofertas e Reservas.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="FACTORY_RUNNER_KIND"></a>FACTORY_RUNNER_KIND

```text
FACTORY_RUNNER_KIND
padrão: personal
exemplo: personal
```

Tipo do Runner registrado: personal, dedicated ou temporary. Lido e validado pelo Runner no cadastro.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="FACTORY_RUNNER_MARGINS"></a>FACTORY_RUNNER_MARGINS

```text
FACTORY_RUNNER_MARGINS
padrão: {} (margens padrão da política de capacidade)
exemplo: {"maxConcurrentRuns":1}
```

Objeto JSON com margens e limites de capacidade do Runner, sobreposto aos padrões da política. JSON inválido encerra o Runner com erro; lido no cadastro.

**Learn:** [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade)

## <a id="FACTORY_RUNNER_NAME"></a>FACTORY_RUNNER_NAME

```text
FACTORY_RUNNER_NAME
padrão: nome do host + local
exemplo: Seu host local
```

Nome de exibição do Runner no cadastro e nas listagens. Lido pelo Runner.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_RUNNER_PROFILE"></a>FACTORY_RUNNER_PROFILE

```text
FACTORY_RUNNER_PROFILE
padrão: local
exemplo: local
```

Perfil do Runner usado pela política de seleção de Runner no Orchestrator. Lido pelo Runner no cadastro.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="FACTORY_RUNNER_TASKS"></a>FACTORY_RUNNER_TASKS

```text
FACTORY_RUNNER_TASKS
padrão: todos os tipos de Task
exemplo: explore,implement
```

Lista separada por vírgulas das Tasks aceitas pelo Runner; valores inválidos são rejeitados no cadastro. Lida pelo Runner.

**Learn:** [Seleção de Runner](../learn/capacity.md#selecao-de-runner)

## <a id="FACTORY_RUNNER_UNMEASURED_SIGNALS"></a>FACTORY_RUNNER_UNMEASURED_SIGNALS

```text
FACTORY_RUNNER_UNMEASURED_SIGNALS
padrão: vazio
exemplo: disk,network
```

Lista separada por vírgulas de sinais declarados como não medidos pelo Runner. Lida e validada no cadastro para limitar a avaliação de capacidade.

**Learn:** [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade)

## <a id="FACTORY_RUNNER_WORKSPACE_ROOT"></a>FACTORY_RUNNER_WORKSPACE_ROOT

```text
FACTORY_RUNNER_WORKSPACE_ROOT
padrão: sem padrão de produção
exemplo: /caminho/do/runtime
```

Aparece apenas nos ambientes montados pelos roteiros de piloto (`apps/runner/src/pilot-*.ts`); o Runner de produção não lê esta variável e usa `FACTORY_WORKSPACE_ROOT` como raiz de workspace.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_RUN_CACHE_DIR"></a>FACTORY_RUN_CACHE_DIR

```text
FACTORY_RUN_CACHE_DIR
padrão: sem padrão (definida por Run)
exemplo: /.../runs/RUN_ID/cache
```

Diretório de cache do Run injetado pelo Runner no ambiente do processo do Harness (também exportado como XDG_CACHE_HOME). Não é configuração do operador.

**Learn:** [Orçamento de cache](../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="FACTORY_RUN_CONTEXT_MAX_BYTES"></a>FACTORY_RUN_CONTEXT_MAX_BYTES

```text
FACTORY_RUN_CONTEXT_MAX_BYTES
padrão: 65536
exemplo: 65536
```

Tamanho máximo em bytes do pacote de Contexto por Run montado pelo Orchestrator. Inteiro positivo; valor inválido gera erro de contexto.

**Learn:** [Contexto por Run](../learn/context-and-recovery.md#contexto-por-run)

## <a id="FACTORY_RUN_DATABASE"></a>FACTORY_RUN_DATABASE

```text
FACTORY_RUN_DATABASE
padrão: sem padrão (definida por Run quando o provisionamento está ligado)
exemplo: sf_run_...
```

Nome do banco PostgreSQL temporário do Run injetado pelo Runner no ambiente do Harness somente quando o provisionamento de banco por Run está ativado. Não é configuração do operador.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_RUN_ID"></a>FACTORY_RUN_ID

```text
FACTORY_RUN_ID
padrão: sem padrão (definida por Run)
exemplo: 3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f
```

Identificador do Run injetado pelo Runner no ambiente do processo do Harness. Não é configuração do operador.

**Learn:** [Run](../learn/overview.md#run)

## <a id="FACTORY_RUN_ROOT"></a>FACTORY_RUN_ROOT

```text
FACTORY_RUN_ROOT
padrão: sem padrão (definida por Run)
exemplo: /.../runs/RUN_ID
```

Caminho absoluto da raiz de runtime do Run injetado pelo Runner no ambiente do Harness. Não é configuração do operador.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_RUN_TMP_DIR"></a>FACTORY_RUN_TMP_DIR

```text
FACTORY_RUN_TMP_DIR
padrão: sem padrão (definida por Run)
exemplo: /.../runs/RUN_ID/tmp
```

Diretório temporário do Run injetado pelo Runner no ambiente do Harness. O `TMPDIR` do processo é outro diretório, dentro do cache regenerável do Run. Não é configuração do operador.

**Learn:** [Limpeza](../learn/context-and-recovery.md#limpeza)

## <a id="FACTORY_SANDBOX"></a>FACTORY_SANDBOX

```text
FACTORY_SANDBOX
padrão: native
exemplo: docker
```

Onde o Runner executa o Harness e os comandos de verificação: `native`, no host, ou `docker`, em um contêiner descartável por comando. Lida pelo Runner.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_SANDBOX_AUTH_FILE"></a>FACTORY_SANDBOX_AUTH_FILE

```text
FACTORY_SANDBOX_AUTH_FILE
padrão: ~/.local/share/opencode/auth.json
exemplo: /caminho/auth.json
```

Credencial do provedor de modelo, montada em leitura só para o Harness. Lida pelo Runner.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_SANDBOX_ENV"></a>FACTORY_SANDBOX_ENV

```text
FACTORY_SANDBOX_ENV
padrão: vazio
exemplo: OPENAI_API_KEY
```

Nomes de variáveis do Runner, separados por vírgulas, que o Harness recebe no Sandbox. Os valores não aparecem nos argumentos do Docker. A verificação recebe só os que não são credenciais. Lida pelo Runner.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_SANDBOX_IMAGE"></a>FACTORY_SANDBOX_IMAGE

```text
FACTORY_SANDBOX_IMAGE
padrão: sem padrão; obrigatória com docker
exemplo: software-factory-sandbox
```

Imagem já presente na máquina. O Runner nunca a baixa e fixa a identidade dela ao iniciar. Lida pelo Runner.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_SANDBOX_NETWORK"></a>FACTORY_SANDBOX_NETWORK

```text
FACTORY_SANDBOX_NETWORK
padrão: bridge
exemplo: factory-restrita
```

Rede do Docker usada pelo Sandbox. `host` é recusada. Lida pelo Runner.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_SANDBOX_STORE"></a>FACTORY_SANDBOX_STORE

```text
FACTORY_SANDBOX_STORE
padrão: sem cache compartilhado
exemplo: /srv/factory-store
```

Diretório absoluto com o cache de pacotes, visto em `/factory/store`. Cada Run guarda as próprias mudanças à parte. Lida pelo Runner.

**Learn:** [Sandbox](../learn/capacity.md#sandbox)

## <a id="FACTORY_TAILSCALE_OPERATORS"></a>FACTORY_TAILSCALE_OPERATORS

```text
FACTORY_TAILSCALE_OPERATORS
padrão: sem padrão
exemplo: alice@example.com
```

Logins aceitos do cabeçalho `Tailscale-User-Login`. Exige escuta em loopback e torna a autenticação obrigatória.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="FACTORY_TEST_DATABASE_URL"></a>FACTORY_TEST_DATABASE_URL

```text
FACTORY_TEST_DATABASE_URL
padrão: o valor de FACTORY_DATABASE_URL ou postgres:///postgres?host=/tmp
exemplo: postgres:///software_factory_test?host=/tmp
```

Conexão PostgreSQL usada apenas pelos testes de @software-factory/store. Não é configuração de produção.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="FACTORY_TTL_BROWSER_SECONDS"></a>FACTORY_TTL_BROWSER_SECONDS

```text
FACTORY_TTL_BROWSER_SECONDS
padrão: 86400
exemplo: 86400
```

TTL em segundos de recursos do tipo browser no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_TTL_CACHE_SECONDS"></a>FACTORY_TTL_CACHE_SECONDS

```text
FACTORY_TTL_CACHE_SECONDS
padrão: 604800
exemplo: 604800
```

TTL em segundos de recursos do tipo cache no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_TTL_DATABASE_SECONDS"></a>FACTORY_TTL_DATABASE_SECONDS

```text
FACTORY_TTL_DATABASE_SECONDS
padrão: 86400
exemplo: 86400
```

TTL em segundos de recursos do tipo database no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_TTL_LOCAL_SERVICE_SECONDS"></a>FACTORY_TTL_LOCAL_SERVICE_SECONDS

```text
FACTORY_TTL_LOCAL_SERVICE_SECONDS
padrão: 86400
exemplo: 86400
```

TTL em segundos de recursos do tipo local-service no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_TTL_PROCESS_SECONDS"></a>FACTORY_TTL_PROCESS_SECONDS

```text
FACTORY_TTL_PROCESS_SECONDS
padrão: 3600
exemplo: 3600
```

TTL em segundos de recursos do tipo process no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_TTL_TEMP_DIR_SECONDS"></a>FACTORY_TTL_TEMP_DIR_SECONDS

```text
FACTORY_TTL_TEMP_DIR_SECONDS
padrão: 86400
exemplo: 86400
```

TTL em segundos de recursos do tipo temp-dir no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_TTL_WORKTREE_SECONDS"></a>FACTORY_TTL_WORKTREE_SECONDS

```text
FACTORY_TTL_WORKTREE_SECONDS
padrão: 86400
exemplo: 86400
```

TTL em segundos de recursos do tipo worktree no Runner. Número não negativo; a Expiração apenas torna o recurso elegível para Limpeza com as provas exigidas.

**Learn:** [Expiração](../learn/context-and-recovery.md#expiracao)

## <a id="FACTORY_VAULT_KEY_FILE"></a>FACTORY_VAULT_KEY_FILE

```text
FACTORY_VAULT_KEY_FILE
padrão: sem padrão
exemplo: /etc/software-factory/vault-keys
```

Arquivo com a chave mestra, lido só pelo Broker. Ele recusa iniciar se outro usuário puder ler o arquivo. A primeira linha é a chave atual; as outras abrem valores antigos até `sf vault rekey`.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="FACTORY_VAULT_SOCKET"></a>FACTORY_VAULT_SOCKET

```text
FACTORY_VAULT_SOCKET
padrão: sem padrão; sem ela, não há cofre
exemplo: /run/software-factory/vault.sock
```

Socket local do Broker. O Broker o cria e o Orchestrator o usa.

**Learn:** [Cofre](../learn/vault.md#cofre)

## <a id="FACTORY_VERIFICATION_TIMEOUT_MS"></a>FACTORY_VERIFICATION_TIMEOUT_MS

```text
FACTORY_VERIFICATION_TIMEOUT_MS
padrão: 60000
exemplo: 60000
```

Timeout em milissegundos das verificações determinísticas executadas pelo Runner no Contrato de entrega de código e nas validações vinculadas. Lido pelo Runner.

**Learn:** [Contrato de entrega de código](../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="FACTORY_VISUAL_CAPTURE_CONTRACT"></a>FACTORY_VISUAL_CAPTURE_CONTRACT

```text
FACTORY_VISUAL_CAPTURE_CONTRACT
padrão: sem padrão (definida por Run com Contrato de captura)
exemplo: /.../runs/RUN_ID/visual-capture-contract.json
```

Caminho do Contrato de captura do Run, injetado pelo Runner no ambiente do Harness. Não é configuração do operador.

**Learn:** [Contrato de captura](../learn/visual-evidence.md#contrato-de-captura)

## <a id="FACTORY_VISUAL_EVIDENCE_DIR"></a>FACTORY_VISUAL_EVIDENCE_DIR

```text
FACTORY_VISUAL_EVIDENCE_DIR
padrão: sem padrão (definida por Run com Contrato de captura)
exemplo: /.../runs/RUN_ID/visual-evidence
```

Diretório autorizado, fora da worktree, onde o Harness grava as imagens e o manifesto de capturas. Não é configuração do operador.

**Learn:** [Contrato de captura](../learn/visual-evidence.md#contrato-de-captura)

## <a id="FACTORY_WEB_DIR"></a>FACTORY_WEB_DIR

```text
FACTORY_WEB_DIR
padrão: build de apps/web do checkout ou da release
exemplo: /srv/intracode/web
```

Pasta do painel compilado que o Orchestrator serve. Usada pelos testes de navegador; uma instalação normal não a define.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)

## <a id="FACTORY_WORKSPACE_ROOT"></a>FACTORY_WORKSPACE_ROOT

```text
FACTORY_WORKSPACE_ROOT
padrão: ~/.software-factory/runtime
exemplo: /caminho/absoluto/para/software-factory-runtime
```

Raiz de runtime do Runner, fora do checkout principal do projeto, onde ficam runs, worktrees, cópias de contexto e recuperação. O Runner cria o diretório ao iniciar; lido pelo Runner.

**Learn:** [Runner](../learn/overview.md#runner)

## <a id="PORT"></a>PORT

```text
PORT
padrão: 4310
exemplo: 4310
```

Porta de escuta do Orchestrator. Ao mudá-la, ajuste [`FACTORY_ORCHESTRATOR_URL`](#FACTORY_ORCHESTRATOR_URL) no Runner, na CLI e no MCP.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator)
