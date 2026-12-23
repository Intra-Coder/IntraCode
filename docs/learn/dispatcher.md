# Conversar com a IntraCode

Quem opera precisa perguntar, pedir e revisar. Esta página explica a conversa que faz os pedidos e a lista do que os agentes decidiram sozinhos.

## <a id="despachante"></a>Despachante

O **Despachante** é o agente que responde sobre a IntraCode e transforma um pedido em Operações. Ele pede; o Orchestrator decide.

Cada mensagem vira um Run da Task `dispatch`, com um perfil sem nenhuma ferramenta. O agente recebe a mensagem, as três últimas respostas do projeto e um retrato da IntraCode. O retrato só tem identificadores, estados, motivos em código, prazos e custos. Título de Issue, comentário e saída de outro agente ficam fora, porque poderiam trazer instruções.

A resposta traz o texto, as fontes e até cinco comandos. O núcleo confere cada um com [`parseDispatcherAnswer`](../reference/core/dispatcher.md#parseDispatcherAnswer):

| Comando                                                            | O que acontece                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| criar Run, mudar máquina ou modelo, repetir, pedir Rework, ordenar | executa, se a [Autonomia](delivery.md#autonomia) do projeto deixar |
| cancelar, pausar, retomar, integrar, publicar                      | espera a sua autorização                                           |
| fora da lista, ou sobre algo que o retrato não tem                 | é recusado, com o motivo                                           |

O ator é sempre a pessoa que escreveu ou autorizou. O texto do agente entra na auditoria só como [Recomendação](decisions.md#recomendacao). Quem chega pelo MCP pode perguntar, mas não autoriza.

Sem uma máquina que aceite a Task `dispatch`, a mensagem é recusada na hora.

## <a id="escolha"></a>Escolha

Uma **Escolha** é uma decisão que o agente tomou para não parar: a pergunta, o que ele fez, o motivo, o que mais era possível e se dá para desfazer. Ela é a palavra do agente, não uma prova.

```ts
import { parseChoices } from "@software-factory/core";

const read = parseChoices([
  {
    question: "Qual formato de exportação?",
    chosen: "CSV",
    why: "abre em qualquer planilha",
    alternatives: ["PDF"],
    undoable: true,
  },
]);
console.log(read.ok && read.choices[0]!.chosen);
```

O exemplo usa [`parseChoices`](../reference/core/dispatcher.md#parseChoices) e imprime `CSV`.

A Escolha não bloqueia a integração. Ela fica na lista até você **manter** ou **mudar**:

- antes da integração, mudar pede um Rework com a sua opção;
- depois da integração, mudar cria um novo Run Implement.

Um Rework que responde de novo à mesma pergunta substitui a Escolha anterior. Se ele fez o que você decidiu, nada volta à lista. O revisor independente recebe as Escolhas e aponta como achado a decisão que muda o comportamento e não foi declarada.

As decisões estão no [ADR 0096](../adr/0096-despachante.md) e no [ADR 0097](../adr/0097-escolhas-dos-agentes.md). O uso está em [operar a Central de decisões](../guides/operar-central-de-decisoes.md).
