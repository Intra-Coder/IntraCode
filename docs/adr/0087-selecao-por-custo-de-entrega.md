# Seleção de modelo por custo da Entrega aceita

A seleção desempatava modelos pelo custo da última tentativa. Um modelo barato que exige Fallback e
dois Reworks ganhava de um modelo mais caro que acerta na primeira vez.

## Decisão

Na **primeira escolha** de um Run, modelos com a mesma distância do esforço recomendado são ordenados
pelo custo por Entrega aceita que tiveram no mesmo projeto e na mesma Task, nos últimos 90 dias.

- **O que conta:** o trabalho inteiro, do primeiro Run ao último da cadeia (`previous_run_id`), com
  Fallback, retry e Rework. Tudo é cobrado do modelo que **começou** o trabalho.
- **O que fica de fora:** trabalho ainda aberto, inclusive entrega que espera aceite.
- **Custo:** a despesa do [ADR 0086](0086-modelo-de-custo.md), com a assinatura rateada. O equivalente
  em API não decide.
- **Amostra:** cada concorrente precisa de 5 trabalhos encerrados, todos com custo conhecido. Se um
  só não tiver, a ordem anterior vale para todos.
- **Sem entrega aceita:** o modelo vai para o fim.

A política, o orçamento, a cota e o esforço continuam filtrando antes. O histórico não troca o esforço:
tickets fáceis vão para o esforço baixo, e comparar esforços diferentes premiaria a facilidade do
ticket. Modelo fixado por uma pessoa e Fallback não usam este critério.

`selection.decided` guarda `telemetry`: se o histórico foi aplicado, o motivo e os números de cada
concorrente. A decisão pode ser refeita a partir do evento.

## Consequências

- A IntraCode não gasta para explorar. Um modelo que nunca começa um trabalho não ganha amostra; a
  pessoa pode fixá-lo em alguns Runs para criá-la.
- Tasks sem Entrega aceita, como Explore, seguem a ordem anterior.
- A recomendação do Modelo de decisão ([`packages/decisions`](../../packages/README.md)) segue escolhendo só o
  esforço. O histórico ordena os modelos dentro dele.
- O custo das revisões não entra, porque depende do projeto e não do modelo que implementou.
