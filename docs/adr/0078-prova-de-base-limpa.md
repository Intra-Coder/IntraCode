# Prova de base limpa para a primeira escrita

O gate dos ADRs [0013](0013-prova-de-restauracao-e-gate-de-autorizacao-escrita.md) e
[0025](0025-autorizacao-escrita-e-contrato-entrega-codigo.md) exige uma Prova de restauração
verificada antes de qualquer escrita. Um `implement` novo não tem trabalho anterior para restaurar,
então nenhum caminho de produção conseguia admiti-lo.

## Decisão

Um Run de escrita precisa de uma de duas provas, escolhida pela linhagem persistida:

| Situação | Prova exigida |
|---|---|
| Existe Prova de restauração no Run ou em um antecessor | A de restauração, verificada e da base do antecessor |
| Um antecessor recebeu modelo e não terminou com entrega nem restauração | A de restauração; sem ela, bloqueia |
| O Run foi reatribuído como órfão | A de restauração; sem ela, bloqueia |
| `implement` ou `ratchet` sem nenhum desses sinais | Base limpa |
| `rework` de entrega que começou em base limpa, na mesma base | A base limpa da entrega de origem |

A **Prova de base limpa** vincula Run, Runner, fencing token, ref, commit e árvore da base:

1. No claim e na confirmação de reservas, a prova pode estar pendente. Nenhum modelo é concedido.
2. O Runner atualiza `refs/remotes/origin/<base>` e declara commit, árvore e ausência de runtime
   anterior em `POST /api/runs/:id/clean-base`. O checkout do projeto não é tocado.
3. O Orchestrator confere detentor, linhagem e ref. Quando consegue ler a branch, o commit precisa
   ser o mesmo; se a base avançou, o Runner tenta de novo, até três vezes. Quando não consegue, a
   prova registra `observedBy: "runner"`.
4. O `permit` de modelo exige a prova. Ela fica em `result.cleanBase`, e relatos de status não a
   criam nem alteram.
5. A worktree nasce no commit provado. Se commit, árvore ou limpeza divergirem, o Harness não inicia.

Uma transferência por saturação muda o detentor e exige nova prova no clone do novo Runner.

Todo Run grava uma Prova de restauração ao terminar. Quando a entrega foi persistida, não havia cópia
para restaurar e a prova fica vazia: isso não conta como trabalho anterior. Uma prova que comparou uma
cópia e a recusou conta.

## Consequências

- Prova ausente, divergente, corrompida, incompleta ou de outra base continua bloqueando.
- Um Retry cujo antecessor tem restauração verificada é admitido por ela.
- `observedBy: "runner"` significa que o Orchestrator não confirmou a base. Isso ocorre quando ele
  não tem acesso de leitura ao remoto.
- Trabalho anterior fora da linhagem, como outro Run do mesmo Ticket, não é considerado. Ele segue
  protegido pela retenção.

## Verificação

Testes do domínio cobrem cada linha da tabela. O teste do Orchestrator em PostgreSQL real cobre a
admissão pela API pública, a recusa de modelo sem prova e a proteção contra adulteração. O piloto
cobre um `implement` admitido sem inserir prova por SQL.
