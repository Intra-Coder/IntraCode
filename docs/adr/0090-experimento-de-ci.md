# Otimização de CI como experimento medido

Uma pipeline fica mais rápida de dois jeitos: trabalhando melhor ou testando menos. Sem medida antes e
depois, os dois parecem iguais.

## Decisão

Uma mudança de CI passa por um **Experimento de CI**, guardado em `ci_experiments`.

1. `open-ci-experiment` guarda a medição atual, a métrica e a hipótese. Cada pipeline tem um
   experimento aberto por vez, para que duas mudanças não se misturem.
2. A mudança entra em um commit só, por um Run comum ou por uma pessoa.
3. `close-ci-experiment` mede de novo e grava o veredito. Ele não é editado depois.

O veredito é uma função pura (`evaluateCiExperiment`). A mudança só é aceita quando todas valem:

- a mediana cai pelo menos 5% e fica abaixo do primeiro quartil da medição inicial;
- todo check que rodava continua rodando;
- nenhuma execução tem menos testes que antes; contagem desconhecida conta como perda;
- tempo de relógio e tempo de máquina não crescem mais de 10% um em troca do outro;
- a parcela de commits que falham e passam sem mudança não aumenta.

Cada lado precisa de 5 execuções com sucesso. Recusado, o Orchestrator cria um Run `implement` que
desfaz o commit; ele segue revisão e integração como qualquer outro.

**Fonte:** GitHub Actions, lido pela API, ou medições locais de `sf ci measure`. O tempo de fila,
preparo, cache e cancelamento só vem do GitHub. O número de testes e o uso de cache chegam por uma
anotação do workflow, `::notice title=factory-ci::tests=1355 cache=hit`.

## Consequências

- Uma medição local vale para comparar com outra da mesma máquina, nunca com a do GitHub.
- Uma melhora real menor que 5% é recusada. Várias pequenas precisam vir juntas em uma hipótese.
- Medições enviadas por arquivo são declaração de quem opera; ficam no registro com o nome da pessoa.
