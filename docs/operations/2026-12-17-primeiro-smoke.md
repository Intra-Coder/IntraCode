# Smoke real em um projeto consumidor — 17/12/2026

Nomes, caminhos e identificadores deste relatório foram anonimizados.

## Resultado

- Task: `explore`
- Ticket: `FACTORY-SMOKE-1`
- Base: `refs/remotes/origin/dev`
- Runner: um Runner local
- Modelo: `opencode-go/deepseek-v4.1-flash-fast#low`
- Estado final: `succeeded`
- Duração: 73,8 s
- Alterações na worktree: nenhuma
- Limpeza: worktree removida, 49 MiB liberados

Artefatos persistidos fora da worktree:

| Tipo | Caminho |
|---|---|
| relatório | `<runtime>/runs/<run-id>/evidence/deliverable.md` |
| resumo | `<runtime>/runs/<run-id>/evidence/run-summary.json` |

## Verificações

- `GET /health` respondeu `ok` com `database: ok`.
- O Runner enviou métricas reais e permaneceu como único Runner ativo.
- A worktree destacada foi criada a partir de `origin/dev`, sem tocar `main`.
- `git worktree list` do projeto consumidor não contém o caminho da IntraCode depois do Run.
- O checkout principal do projeto consumidor permaneceu limpo em `main`.
- O processo do Run não permaneceu ativo.
- O relatório final foi extraído do stream do OpenCode sem registrar raciocínio interno.

## Achado transportado para o plano

O Explore confirmou que o PostgreSQL local do projeto consumidor contém bancos de teste acumulados, sem vínculo com um Run. A IntraCode não os removeu: a propriedade do Run e a ausência de consumidor
não estavam comprovadas. O inventário e a expiração de bancos temporários entram na próxima etapa de
limpeza, antes de qualquer remoção automática.
