# QA por intenção

Um teste verde diz que o código faz o que o teste pede. O QA responde outra pergunta: uma pessoa consegue o que veio fazer?

## <a id="intencao"></a>Intenção

Uma **Intenção** é um objetivo na língua do domínio, com um resultado que aparece na tela. Ela diz de onde a pessoa parte, que ações espera fazer e que critérios da Spec prova. O agente que a executa recebe só o objetivo.

## <a id="orcamento-de-atrito"></a>Orçamento de atrito

O **Orçamento de atrito** é escrito antes da execução: o caminho esperado mais os desvios tolerados. Passar dele só reprova quando a causa está na tela. Se o agente apenas se perdeu, a resposta é inconclusiva.

## <a id="avaliacao-de-qa"></a>Avaliação de QA

Uma **Avaliação de QA** junta a auditoria sem agente e, para cada Intenção, execuções independentes. O navegador registra os sinais; o núcleo decide. O texto do agente não conta.

```ts
import { judgeIntention, type QaTrail } from "@software-factory/core";

const silent: QaTrail = {
  outcome: "reached",
  steps: [
    {
      action: "click",
      target: 'button "Salvar"',
      address: "/conta",
      signals: [{ kind: "silent-action", detail: '/conta: button "Salvar"' }],
      picture: null,
      at: 900,
    },
  ],
  shortest: 1,
  missed: null,
};
const answer = judgeIntention({ path: ["salvar"], maxDeviations: 1 }, [
  silent,
  silent,
]);
console.log(answer.verdict, answer.cause);
```

O exemplo usa [`judgeIntention`](../reference/core/qa.md#judgeIntention) e imprime `failed failed-path`: salvou, mas a tela não disse nada em duas execuções.

| Veredito                              | Quando                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| cumprida                              | duas execuções chegaram ao resultado pelo caminho esperado, sem sinal de defeito |
| reprovada, função ausente ou quebrada | a função falha ou não existe                                                     |
| reprovada, caminho falho              | a função existe e a tela impede ou confunde                                      |
| inconclusiva                          | a evidência não basta, inclusive por erro do agente                              |

## <a id="regressao-de-qa"></a>Regressão de QA

Quando uma Intenção reprovada passa em uma reavaliação, o caminho gravado vira **Regressão de QA**. As auditorias seguintes o repetem sem agente. A decisão está no [ADR 0095](../adr/0095-qa-por-intencao.md) e o uso, em [avaliar uma entrega](../guides/avaliar-com-qa.md).
