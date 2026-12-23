# Releases instaladas à parte e limites da automanutenção

A IntraCode só rodava de um checkout. Um `git pull` ou uma edição mudava o código em uso, não havia volta
rápida, e gerenciar o próprio repositório significaria um Run alterar o código que o executa.

## Decisão

**Release.** `bun run release install` extrai um commit com `git archive` para
`~/.software-factory/releases/<commit>`, instala as dependências travadas e compila o painel. O diretório
só recebe o nome final quando está completo. Cada papel (`orchestrator`, `runner`) tem um link para a
release em uso e outro para a anterior, e os dois papéis atualizam de forma independente.

**Ativação.** O banco é salvo antes de trocar o Orchestrator. A troca só vale quando `/health` responde
com o commit novo, ou quando o Runner segura a sua trava. Sem isso, a release anterior volta. Uma release
que não iniciou nunca vira destino de rollback.

**Serviços.** systemd de usuário no Linux e launchd no macOS, sem root. O segredo fica no arquivo de
ambiente com modo 600, que só o Bun lê. O Compose cobre PostgreSQL e Orchestrator em Linux. Ele usa a rede
do host, porque o Orchestrator só escuta em loopback ou na Tailnet ([ADR 0080](0080-acesso-autenticado-pela-tailnet.md)).

**Automanutenção.** Aos gates dos ADRs [0063](0063-politica-automanutencao-revisao-humana.md) e
[0064](0064-proibicao-trigger-recursivo-automanutencao.md) somam-se dois, verificados na oferta do Run:

| Motivo do bloqueio | Condição |
|---|---|
| `self-maintenance-budget-unconfigured` | O projeto da IntraCode não tem Orçamento próprio |
| `self-maintenance-checkout-in-use` | O processo roda do `repoPath` do projeto |

O Runner repete a segunda condição no próprio host. Instalar uma entrega continua sendo ato humano: a
IntraCode não atualiza a si mesma.

**Nova tentativa com espera.** O Orçamento obrigatório expôs um laço: sem saldo, a validação terminava
`blocked` e o ciclo seguinte criava outro Run, a cada segundo. Revisão e validação do mesmo commit que
terminam sem veredito agora esperam entre uma tentativa e outra: a primeira repetição é imediata, a
seguinte espera 10 segundos, e o tempo dobra até 1 hora. Base nova ou commit novo não espera.

## Consequências

- O rollback supõe que o esquema do banco só cresce. Remover ou renomear coluna exige duas releases, com a
  expansão antes.
- Parar o Runner cancela o Run em andamento. A atualização deve esperar por ele.
- Mudanças feitas entre um backup e a sua restauração se perdem. Por isso o rollback não restaura.
- `tools/release/smoke/run.sh` prova o ciclo em Linux. O agente do launchd é validado como arquivo, mas
  ainda não foi exercitado em um Mac.
