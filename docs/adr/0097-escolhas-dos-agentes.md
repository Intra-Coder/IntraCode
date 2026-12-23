# Escolhas que os agentes fizeram sem esperar

Status: aceito. O servidor e a CLI estão prontos e provados com um agente roteirizado; falta medir com um
modelo real.

Um agente encontra dúvidas que o pedido não resolve. Parar em todas atrasa o trabalho; escolher em
silêncio esconde uma decisão da pessoa dentro do código.

## Decisão

A **Escolha** é o registro de uma decisão que o agente tomou para não parar: pergunta, opção
escolhida, motivo, alternativas e se dá para desfazer. O agente a declara junto da resposta final do
Run, até dez de cada vez, e o Orchestrator a guarda ligada ao Run. Uma lista fora do formato é recusada
inteira, com um evento no Run.

- **Quando escolher.** Só quando a opção pode ser desfeita. Uma dúvida sem volta continua bloqueando o
  Run, como já acontece.
- **O que ela vale.** O registro é alegação do agente. Ele não prova que o código segue a opção.
- **Revisão.** Uma pessoa responde com **manter** ou **mudar** pela Operação `review-choice`. Mudar
  cria trabalho conforme o ponto em que a entrega está:

| Entrega | O que "mudar" faz |
| --- | --- |
| Persistida e ainda não integrada | pede Rework com a opção escolhida pela pessoa |
| Integrada ou publicada | cria um Run Implement novo, porque desfazer agora é outra mudança |

- **Sem resposta, nada para.** A Escolha não bloqueia a integração e continua na lista até alguém
  responder ou um Rework da mesma entrega responder à mesma pergunta. Se o Rework repete o que a pessoa
  já decidiu, a pergunta não volta.
- **Só uma pessoa responde**, pelo painel ou pela CLI. Pelo MCP, a Operação é recusada.

A central de decisões mostra as duas listas separadas: o que **espera a pessoa** e o que **já foi
escolhido e aguarda revisão**.

## Consequências

- Uma escolha que o agente não declarou não aparece. A revisão independente recebe as Escolhas da
  entrega e aponta como achado uma decisão não declarada que mude o comportamento.
- Runs antigos não têm Escolhas; a lista começa vazia.
