# Diagnóstico do painel

Feito em 23/12/2026 sobre o painel atual, com dados de exemplo, em 1440 px e em 390 px, claro e escuro.
Cobre as 13 telas. O painel descrito aqui foi substituído; a última seção diz como cada ponto ficou.

## O que atrapalha quem usa

| Problema                             | Onde se vê                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| O painel mostra códigos internos     | `base-unobserved, missing-proof, run-not-succeeded, source-delivery-unavailable` aparecem como motivo |
| O trabalho não tem nome              | Um Run aparece por UUID, até três na mesma tela, e pela referência do ticket                          |
| Verde sem prova                      | "Concluído" fica verde mesmo quando nenhuma prova foi aceita                                          |
| O que espera a pessoa não se destaca | Uma entrega pronta para integrar não gera aviso; é preciso abrir o Run para descobrir                 |
| Nada diz o que mudou                 | Não há "desde a sua última visita"                                                                    |
| Responder a um bloqueio cansa        | 3 cliques, 2 textos obrigatórios e uma janela                                                         |
| Partes somem no celular              | Até 698 px de conteúdo ficam fora da tela, só alcançáveis com rolagem lateral                         |

## Acessibilidade

O `axe-core` achou três tipos de problema, em 4 das 13 telas:

| Regra                                                                | Gravidade |
| -------------------------------------------------------------------- | --------- |
| `link-in-text-block`: link que só a cor distingue do texto           | séria     |
| `scrollable-region-focusable`: área que rola e o teclado não alcança | séria     |
| `empty-table-header`: coluna sem nome                                | leve      |

## O que o painel novo precisa do Orchestrator

- um título humano para cada trabalho;
- a data da última visita de cada pessoa, para contar o que mudou desde então;
- uma decisão pendente para "pronto para integrar", como já existe para Run bloqueado, confirmação e
  automanutenção;
- a tradução de cada motivo de recusa para uma frase com o próximo passo.

## Como ficou

A forma aprovada está no [ADR 0084](../adr/0084-painel-web.md#forma-do-painel). `bun run test:web` prova o
que segue em um Chromium real, contra um Orchestrator e um PostgreSQL reais, com dados de exemplo.

| Problema                             | Agora                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| O painel mostra códigos internos     | Cada motivo tem uma frase; o código só aparece quando é desconhecido              |
| O trabalho não tem nome              | O nome vem do pedido, da Issue ou do plano                                        |
| Verde sem prova                      | Terminado sem prova aparece como "Só o agente diz"                                |
| O que espera a pessoa não se destaca | Decisões reúne tudo o que espera, com a resposta na própria linha                 |
| Nada diz o que mudou                 | O Resumo conta o que mudou desde a última visita                                  |
| Responder a um bloqueio cansa        | Um clique e um texto                                                              |
| Partes somem no celular              | 27 telas sem corte em 320, 390, 820 e 1440 px                                     |
| Acessibilidade                       | `axe-core` sem achados nas 27 telas, nos três temas; tudo se alcança pelo teclado |

Não foi provado: um aparelho real da Apple, um leitor de tela real e a conversa com um modelo real.
