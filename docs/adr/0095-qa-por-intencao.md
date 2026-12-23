# QA por intenção, com veredito do sistema

Testes verdes provam que o código faz o que o teste diz. Não provam que uma pessoa consegue usar o que
foi entregue. Um agente que navega e conclui "funcionou" também não prova: ele adivinha caminhos,
contorna obstáculos e tende a aprovar o que vê.

## Decisão

Uma **Avaliação de QA** julga uma entrega, um PR da IntraCode, um endereço do projeto ou a base. O agente
age; o navegador registra; o núcleo julga. O que o agente escreve não é evidência.

| Parte                       | Faz                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `packages/core/lib/qa-*.ts` | valida o plano e o relatório, e decide o veredito. Só dados, sem navegador           |
| `packages/browse`           | abre a jornada, registra cada passo e seus sinais, repete caminhos e faz a auditoria |
| `apps/browse`               | oferece a jornada ao agente por MCP, ou roda a auditoria sem agente                  |
| Runner                      | executa os dois no Sandbox do Run e envia os arquivos                                |
| Orchestrator                | cria os Runs, junta as execuções e encerra a Avaliação                               |

### Duas camadas

1. **Auditoria, sem agente.** Roda uma vez por Avaliação, antes da primeira jornada: contratos HTTP e
   comandos da Spec, erros de página, respostas 5xx e 404, regras WCAG A e AA pelo `axe-core`, telas
   cortadas no celular, botões que não respondem, formulários enviados só com os campos de texto e as
   regressões guardadas. Um achado só reprova se acontecer de novo em um perfil limpo.
2. **Jornadas, com agente.** Cada execução é um Run da Task `qa`, com o perfil `tester`: nenhuma
   permissão além do navegador, em modelo econômico. O agente recebe o objetivo na língua do domínio.
   Ele **não** recebe o caminho esperado nem como o resultado é reconhecido, porque miraria neles.

### Vereditos

Cada intenção termina em **cumprida**, **reprovada** ou **inconclusiva**. Duas execuções sem memória uma
da outra precisam concordar; a terceira desempata. No máximo cinco são tentadas.

- **Cumprida:** duas execuções chegaram ao resultado dentro do **Orçamento de atrito** e nenhuma viu
  sinal de defeito.
- **Reprovada, função ausente ou quebrada:** erro do servidor ou da página, ação que nada faz, ou
  controle que nenhuma tela tem.
- **Reprovada, caminho falho:** a função existe e a tela atrapalha. Vale para controle sem nome,
  controles iguais, texto que parece botão, ação sem resposta, erro que não explica e caminho longo.
- **Inconclusiva:** o agente se perdeu e a tela não explica por quê. Nunca vira verde.

O sinal precisa se repetir em duas execuções. Um caminho longo só reprova depois que o navegador, sozinho,
tira os passos dispensáveis e repete o resto do zero: se nem o mais curto cabe no orçamento, o desvio é
da aplicação. Um contorno, como digitar um endereço, fica na evidência e impede o verde.

### Sem Spec

O agente explora e propõe intenções. Elas são **hipótese**: podem achar uma função quebrada, mas não
reprovar uma expectativa que ninguém confirmou, nem aprovar. Uma pessoa confirma, pelo painel ou pela
CLI, e a mesma evidência é julgada de novo. Um plano que chega pela superfície `mcp` também é hipótese.

### Fechar o ciclo

`report-qa` pede confirmação. Ela cria uma Issue com os passos e pede o Rework da entrega. Quando o
Rework termina, a reavaliação abre sozinha. O que falhou e passou a funcionar vira uma **regressão**: o
caminho gravado é repetido, sem agente, em toda auditoria seguinte.

Com `policy.qa.required`, a integração de uma entrega também exige que a Avaliação mais recente dela, no
mesmo commit e com intenções confirmadas, tenha terminado cumprida. Sem isso, a recusa diz
`intention-not-proven`. O padrão é não exigir, porque nem todo projeto tem tela.

## Limites

- Repetir caminhos, preencher formulários e apertar botões mudam dados. Isso só acontece na aplicação da
  worktree. Em um endereço compartilhado, a auditoria apenas lê.
- O endereço precisa estar em `policy.browse.origins`.
- Um PR que não nasceu na IntraCode é recusado: o código é de estranhos, e avaliá-lo é executá-lo.
- `policy.qa.commands` dá nome aos comandos que um plano pode citar. A Spec cita o nome; não escreve shell.
- A entrega só recebe Rework pelo QA depois da Revisão automática, como qualquer outro feedback.

## Alternativas recusadas

- **O agente dá o veredito.** Aprovação sem prova, e muda a cada modelo.
- **Uma execução só.** Não separa erro do agente de defeito da tela.
- **Testes escritos com seletores internos.** Passam quando a pessoa não consegue passar.
- **Repetir até ficar verde.** Esconde o defeito intermitente. Aqui, o que não se repete fica escrito e
  deixa a Avaliação inconclusiva.

## Verificação

O grupo opcional `qa` do piloto usa Runner, Chromium e PostgreSQL reais, com um agente roteirizado que
sempre diz que tudo funcionou. Uma entrega com dois defeitos é reprovada com as duas causas certas, vira
Issue e Rework, e a correção passa em uma reavaliação que ninguém pediu. A medição com agentes reais está
em [QA na loja de exemplo](../operations/2026-12-23-qa-na-loja-de-exemplo.md), e o uso em uma aplicação de
verdade, em [QA sobre o painel](../operations/2026-12-23-qa-no-painel.md).
