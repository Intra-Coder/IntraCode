# Cofre e integrações

Um QA de verdade entra com conta de teste, lê a caixa de e-mail e consulta serviços. O agente precisa do mesmo, sem ver nenhuma credencial.

## <a id="cofre"></a>Cofre

O **Cofre** guarda credenciais, chaves de API, cookies, sementes TOTP e certificados por projeto e ambiente. O valor é selado no aparelho de quem cadastra e só um processo separado, o **Broker**, consegue abri-lo. Nem o banco, nem o Orchestrator, nem o painel leem um valor de volta: só dá para substituir.

Cada segredo tem um destino fixo: uma [Integração](#integracao) ou as origens em que o [Navegador do Run](visual-evidence.md#navegador-do-run) pode usá-lo. Mudar o destino no banco torna o valor ilegível. A decisão está no [ADR 0094](../adr/0094-cofre-e-broker.md) e as ameaças, no [modelo de ameaças](../operations/2026-12-23-modelo-de-ameacas-do-cofre.md).

## <a id="concessao-de-segredo"></a>Concessão de segredo

Um segredo cadastrado ainda não serve para nada. Uma pessoa concede **ações nomeadas** a uma Task ou a um único Run, por até 30 dias. O Orchestrator confere cada uso e o registra, inclusive os recusados.

```ts
import { evaluateSecretUse, SECRET_REFUSALS } from "@software-factory/core";

const decision = evaluateSecretUse({
  run: { id: "run-1", task: "explore", active: true, externalText: false },
  secret: { environment: "production", expiresAt: null },
  grants: [],
  action: "mailpit.delete",
  effect: "destructive",
  now: new Date(),
});
console.log(decision.ok ? decision.grantId : SECRET_REFUSALS[decision.reason]);
```

O exemplo usa [`evaluateSecretUse`](../reference/core/vault.md#evaluateSecretUse) e imprime que em produção só há leitura. Outras três regras limitam o estrago de um texto de estranhos:

- Um Run cujo pedido veio do GitHub, ou que continua um deles, só usa uma Concessão que nomeie aquele Run.
- Uma ação que gera custo, expõe algo na internet ou destrói dados fora de `test` também precisa de uma Concessão para aquele Run.
- Um navegador que abre a aplicação da worktree só recebe segredos do ambiente `test`, porque o código daquela página ainda não foi revisado.

Um agente que fala pela superfície `mcp` pode pedir, mas não conceder.

## <a id="variavel-do-projeto"></a>Variável do projeto

Uma **Variável do projeto** vai para os processos que o Run inicia a partir do projeto: a aplicação, os comandos da auditoria de QA e a verificação. As legíveis ficam no banco. As secretas ficam no Cofre e pedem uma Concessão com a ação `process`. O agente recebe só os nomes.

O `.env.example` da branch base diz quais nomes o projeto espera:

```ts
import { parseEnvExample, variableNameProblem } from "@software-factory/core";

console.log(parseEnvExample("# Banco dos testes\nDATABASE_URL=\n"));
console.log(variableNameProblem("NODE_OPTIONS"));
```

O exemplo usa [`parseEnvExample`](../reference/core/vault.md#parseEnvExample) e [`variableNameProblem`](../reference/core/vault.md#variableNameProblem). Nomes que mudam como um programa roda são recusados.

**O agente consegue ler esses valores se quiser**, porque escreve o código que os recebe. A IntraCode os oculta de logs, páginas e artefatos, e recusa uma entrega que os contenha, mas isso é uma rede de segurança. Cadastre só valores de teste descartáveis. A decisão está no [ADR 0099](../adr/0099-variaveis-do-projeto-e-configuracoes.md).

## <a id="conta-de-teste"></a>Conta de teste

Uma **Conta de teste** é uma credencial do Cofre para a aplicação da worktree, com uma nota que diz quem ela é, como "administradora". Com a ação `process`, o seed do projeto recebe o usuário e a senha para criá-la. Com a ação `browser`, o agente entra com ela sem ver a senha. Os nomes das variáveis saem do nome da conta, com [`seedVariables`](../reference/core/vault.md#seedVariables):

```ts
import { seedVariables } from "@software-factory/core";

console.log(seedVariables("dona-da-loja").password);
```

O exemplo imprime `SEED_DONA_DA_LOJA_PASSWORD`. Veja [como preencher variáveis e contas](../guides/preencher-variaveis-e-configuracoes.md).

## <a id="integracao"></a>Integração

Uma **Integração** é uma entrada do catálogo: o que o serviço faz, qual segredo usa e quais ações são de leitura, escrita ou destrutivas. O agente cita a ação; o Broker monta a chamada, põe a credencial e devolve só os campos que a ação declara, com o segredo oculto. O catálogo tem e-mail, webhooks, pagamentos, erros, DNS, deploys e hospedagem; a decisão está no [ADR 0098](../adr/0098-catalogo-de-integracoes.md). Veja [como cadastrar e conceder](../guides/guardar-segredos-no-cofre.md).
