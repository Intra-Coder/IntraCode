# Cancelar, redirecionar e pedir correção como Operações estruturadas

Uma pessoa não conseguia parar um Run em execução, escolher onde ele roda nem devolver uma entrega já
aprovada. A saída era mexer no banco ou esperar o Run terminar.

## Decisão

Três operações novas entram no catálogo, disponíveis em API, CLI, MCP e web.

| Operação | Aceita quando | Efeito |
| --- | --- | --- |
| `cancel-run` | Run não terminou; exige confirmação | Run `cancelled`, autoridade revogada na mesma transação |
| `redirect-run` | Run `queued` | Muda ou devolve à IntraCode o Runner e o modelo |
| `request-rework` | Entrega bem-sucedida e revisada, sem Rework em andamento | Um Rework com o feedback como achado, na mesma branch e no mesmo PR |

**Cancelamento.** O Orchestrator só retira a autoridade. O Runner percebe na próxima confirmação de
progresso e encerra o Harness. O que não foi entregue fica preservado para recuperação, como em qualquer
falha, até o prazo de retenção.

**Direcionamento.** `create-trigger` e `redirect-run` aceitam `runnerId` e `model`. O modelo precisa
estar em `allowedModels`: a escolha restringe a política e nunca a amplia. As verificações de capacidade,
cota e elegibilidade continuam valendo. Um Run direcionado a um Runner ausente espera na fila.

**Correção.** O feedback conta no limite de tentativas de Rework. O texto vira achado delimitado; ele não
altera o Contrato de revisão nem dispensa a nova Revisão automatizada.

## Consequências

- Um Runner sem rede só para quando sua autoridade expira, mas nada que ele envie depois é aceito.
- Redirecionar um Run em execução exige cancelar e tentar de novo.
