# QA sobre o painel

O QA do [ADR 0095](../adr/0095-qa-por-intencao.md) usado no próprio painel, com uma IntraCode de exemplo nova
para cada jornada. Agentes de um modelo econômico receberam só o objetivo, sem o código e sem o caminho. Eles
agem pelas mesmas ferramentas do Run e quem dá o veredito é o sistema.

## Intenções

| Objetivo                                       | Veredito | Menor caminho | Esperado |
| ---------------------------------------------- | -------- | ------------- | -------- |
| Responder a dúvida de um agente                | cumprida | 3 ações       | 3        |
| Entregar a chave de teste de um serviço        | cumprida | 4             | 5        |
| Cadastrar uma pessoa de mentira para os testes | cumprida | 6             | 6        |
| Preencher a variável que falta                 | cumprida | 4             | 4        |
| Deixar a tela com cores quentes                | cumprida | 2             | 2        |
| Descobrir quanto se gastou em 30 dias          | cumprida | 1             | 1        |
| Mudar a escolha que um agente fez sozinho      | cumprida | 3             | 4        |
| Autorizar o que o Despachante pediu            | cumprida | 1             | 1        |
| Pedir uma investigação                         | cumprida | 3             | 3        |
| Perguntar ao Despachante                       | cumprida | 3             | 3        |
| Mudar a frequência da consulta ao GitHub       | cumprida | 7             | 6        |
| Pausar as construções de um projeto            | cumprida | 3             | 3        |

Cada uma teve duas execuções que concordaram. Cinco foram repetidas com agentes novos, porque o resultado
que eu escrevi citava só um pedaço do texto da tela. O caminho estava certo em todas.

## Auditoria sem agente

Todas as telas do menu, o quadro, os disparos e oito Runs em estados diferentes: cada botão apertado, regras
de acessibilidade e tela de celular. Resultado final: **nenhum achado**.

## O que o uso real corrigiu

No painel:

- Autorizar um pedido no Resumo tirava o item da lista sem dizer se deu certo. Agora a tela diz, também
  quando a IntraCode recusa.
- Os botões "Pausar" de projetos diferentes tinham o mesmo nome para leitor de tela.
- O exemplo de uma variável vinha preenchido como se fosse o valor.
- "Preencher" se anunciava como "Mudar" para leitor de tela.
- "Ninguém pode usar", em uma chave recém-guardada, soava como erro. "Somou à conta" parecia o gasto total.

No Despachante, um comando em execução aparecia como "espera você".

No QA:

- Uma aplicação com conexão ao vivo nunca parecia parada: cada passo esperava 6 s. Agora espera cerca de
  meio segundo.
- Telas com a rota depois do `#` contavam como uma só, e a auditoria não seguia os links delas.
- Apertar a opção que já está escolhida contava como ação sem resposta.
- Um resultado citado pela metade ficava "inconclusivo" sem explicação. Agora o motivo mostra o texto inteiro.

## O que não foi provado

- Os agentes usaram as ferramentas do Run por uma ponte, fora do OpenCode e do Sandbox Docker.
- Um só agente fez várias jornadas nas primeiras rodadas, então a memória não era de todo independente.
- Nenhuma pessoa usou o painel em um aparelho real nem com leitor de tela.
