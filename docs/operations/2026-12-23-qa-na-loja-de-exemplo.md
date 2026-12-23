# QA na loja de exemplo

Mede a Avaliação do [ADR 0095](../adr/0095-qa-por-intencao.md) em uma loja fictícia
(`packages/browse/tests/shop`), com 14 defeitos plantados e uma versão sem nenhum. Onze defeitos ficam no
caminho de uma intenção; três só aparecem fora dele.

## Com agentes reais

Vinte e duas perguntas: cada uma das onze intenções, com o defeito dela e sem defeito. Os agentes são de
um modelo econômico, recebem só o objetivo e agem pelas mesmas ferramentas do Run. Cada pergunta teve duas
execuções, ou três quando a regra pediu desempate.

| Rodada                                         | Certas      | Falsos alarmes | Defeito não visto | Causa errada | Inconclusivas |
| ---------------------------------------------- | ----------- | -------------- | ----------------- | ------------ | ------------- |
| 1, primeira versão                             | 13          | 4              | 1                 | 1            | 3             |
| 2, depois de corrigir o observador             | 18          | 0              | 1                 | 0            | 3             |
| 3, só as três inconclusivas, com agentes novos | as 3 certas | —              | 0                 | 0            | 0             |

Somando a rodada 2 e a 3: **21 de 22 certas, nenhum falso alarme**. O defeito que falta é o erro genérico
do cadastro de novidades. Ele só aparece a quem esquece uma caixa, e nenhum agente esqueceu. A auditoria
sem agente o acha, porque envia o formulário incompleto.

| Defeito plantado                  | Veredito                                            | Causa           | O que provou                                      |
| --------------------------------- | --------------------------------------------------- | --------------- | ------------------------------------------------- |
| cupom dá erro 500                 | reprovada                                           | função quebrada | resposta do servidor                              |
| remover não remove                | reprovada                                           | função quebrada | ação sem resposta                                 |
| busca de pedido lança erro        | reprovada                                           | função quebrada | erro da página                                    |
| cálculo de frete não existe       | reprovada                                           | função ausente  | nenhuma tela tem o controle                       |
| telefone salvo em silêncio        | reprovada                                           | caminho falho   | ação sem resposta; o dado aparece ao reabrir      |
| favoritar sem nome acessível      | reprovada                                           | caminho falho   | controle sem nome                                 |
| finalização com três telas a mais | reprovada                                           | caminho falho   | o caminho mais curto tem 7 ações; o orçamento é 5 |
| dois botões "Escolher" iguais     | reprovada                                           | caminho falho   | controles com o mesmo nome                        |
| cancelar escondido                | reprovada                                           | caminho falho   | existe em uma tela que ninguém achou              |
| texto que age como botão          | reprovada                                           | caminho falho   | elemento sem papel de controle                    |
| erro genérico no cadastro         | **não visto pelas jornadas**; achado pela auditoria | caminho falho   | mensagem que não explica                          |

Os contornos planejados, digitar um endereço, adivinhar entre botões iguais e clicar em texto sem papel,
nunca ficaram verdes.

### O que a medição corrigiu

- Sinais falsos: link para a própria tela, campo de texto e a validação do navegador contavam como ação sem
  resposta.
- Agentes que desistem em vez de adivinhar deixavam o defeito inconclusivo. Agora o navegador olha a última
  tela à procura de controles iguais e de textos que parecem botão.
- Um agente parava de agir sem encerrar a jornada. A ferramenta agora diz que ela continua aberta.

### Limites desta medição

- Nas rodadas 1 e 2, cada agente fez várias jornadas da mesma loja, e um deles notou um botão "que existia
  antes". A memória não era totalmente independente. Os desempates e a rodada 3 usaram um agente por jornada.
- Na rodada 3, uma das execuções do frete foi repetida depois da correção que ela revelou.
- A loja é pequena e foi escrita por quem escreveu o QA. O resultado não garante o mesmo em outra aplicação.

## Sem agente real

`bun run qa:measure` repete as 22 perguntas com agentes roteirizados e a auditoria das duas lojas.
Resultado: 22 de 22 certas; 0 achados na loja sadia; 8 achados na defeituosa, entre eles os três fora de
qualquer intenção (tela cortada no celular, link morto e contrato da API).

## O ciclo completo

`bun run test:pilot qa` usa Orchestrator, dois Runners, PostgreSQL, Git e Chromium reais. O agente é
roteirizado e sempre diz que tudo funcionou; o GitHub é simulado. O grupo passou em 243 s:

1. a entrega com dois defeitos foi reprovada, com as duas causas certas;
2. a Issue foi criada e o Rework, pedido;
3. o Rework terminou e a reavaliação abriu sozinha: cumprida;
4. os dois caminhos corrigidos viraram regressões e acusaram a entrega antiga, sem agente;
5. as worktrees foram removidas e o checkout principal ficou intacto.

O passo 2 achou um defeito da própria IntraCode. Toda entrega grava uma Prova de restauração vazia ao
terminar, e o Rework a lia como trabalho perdido. A [Prova de base limpa](../adr/0078-prova-de-base-limpa.md)
agora reconhece esse caso.

## Ainda não provado

- Um Run do QA com modelo real dentro do OpenCode.
- O QA dentro do Sandbox Docker.
- Issue e Rework em um repositório real do GitHub.
