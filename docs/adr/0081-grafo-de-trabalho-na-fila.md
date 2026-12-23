# Grafo de trabalho aplicado na fila

O [ADR 0023](0023-decomposicao-recortes.md) valida as dependências dentro de um plano, mas a fila as
ignorava: um recorte bloqueado podia ser oferecido, e Issues não tinham relação de bloqueio.

## Decisão

Um grafo por projeto liga recortes, Issues e Runs por **Dependências**. A referência é
`slice:<uuid>`, `issue:<owner>/<repo>#<número>` ou `run:<uuid>`. A Issue criada para um recorte é o
mesmo nó que ele.

**De onde vêm as arestas.** Das dependências do plano, da operação `set-work-dependency` e das linhas
`Blocked by: #1` ou `Bloqueada por: #1` de Issues abertas. O corpo de uma Issue não é confiável, mas
só consegue atrasar a própria Issue. A leitura acontece antes de o poll aceitar Triggers.

**Quando um nó termina.** Um recorte ou uma Issue termina com entrega integrada, com Issue fechada
como concluída no GitHub ou com a operação `set-work-completion`. Um Run bem-sucedido de Implement é
uma entrega em revisão, não código na base, e por isso não libera dependentes. Reabrir a Issue volta
a bloquear.

**O que é guardado.** Só `work_dependencies` e `work_completions`. Elegibilidade, caminho crítico e
ordem são calculados na transação do claim, então uma conclusão vale no claim seguinte.

**Efeito na fila:**

1. `implement` com bloqueio aberto não é oferecido e não segura os demais. O motivo fica em
   `selection.waiting` e no evento `queue.blocked-by-dependency`. Review e Rework continuam, porque
   terminam trabalho já iniciado.
2. Recortes com `paths` em comum não ficam em andamento ao mesmo tempo (`queue.path-conflict`). O
   recorte ocupa seus caminhos até terminar ou até o Run falhar ou bloquear.
3. Com a mesma prioridade, vem primeiro o nó com a maior cadeia aberta à frente, depois o que libera
   mais nós, depois o mais antigo. A prioridade declarada continua acima do grafo.

**Ciclos.** Toda escrita verifica o grafo inteiro com um lock por projeto. Uma operação que fecharia
um ciclo é recusada com `409`; uma linha de Issue que fecharia um ciclo é ignorada com aviso.

## Consequências

- Uma dependência desconhecida bloqueia, porque não é possível provar que terminou.
- `paths` é a expectativa do plano. O conflito real continua decidido pela Integração validada.
- Uma Issue fechada como "não planejada" não libera dependentes; uma pessoa decide.
- Sem recortes, arestas ou `paths`, a fila se comporta como antes.
