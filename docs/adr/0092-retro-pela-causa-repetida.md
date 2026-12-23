# A Retro parte da causa que se repete

A Proposta Retro somava tentativas falhas das entregas integradas e sugeria "reduzir falhas". Quem lia
não sabia o que corrigir. E como só entrega integrada entrava na amostra, o projeto em que nada
terminava não recebia proposta nenhuma.

## Decisão

`listRunTroubles` lê todos os Runs do período, entregues ou não, e devolve códigos: tentativa falha, Run
falho, Run bloqueado e revisão recusada. `findRecurrences` agrupa por Task, tipo e causa. **Uma causa
conta a partir de 3 Runs distintos**; três falhas no mesmo Run contam uma vez.

Havendo repetição, a mais frequente define a proposta:

- o problema diz a causa e quantos Runs da Task ela atingiu;
- a evidência lista os Runs, as ocorrências e o custo;
- a métrica esperada é a taxa de repetição (`run-recurrence` v1), com meta de metade.

Sem repetição, vale o critério anterior, de custo por Entrega aceita. O período é o do gatilho; na
amostra, são os últimos 30 dias.

Nada muda na autoridade: a proposta fica `pending`, e só `decide-retro-proposal` cria trabalho. Texto de
erro, prompt e relatório continuam fora.

## Consequências

- Uma causa mal classificada gera uma proposta mal dirigida. `unclassified` repetido já é um pedido para
  melhorar a classificação.
- A meta é conferida na Retro seguinte: se a causa ainda se repete, ela aparece de novo.
