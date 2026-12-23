# Perfis de agente nativos do OpenCode e contexto por camadas com orçamento

O Runner montava um prompt único e duas listas de permissão, sem registrar com quais instruções o
agente trabalhou nem quanto contexto recebeu. Um Run sucessor também não via por que o anterior falhou.

## Decisão

**Perfis.** `architect`, `implementer`, `reviewer`, `qa` e `researcher` são dados versionados no core. O
Runner os entrega como agentes nativos do OpenCode (`agents` na configuração e `--agent`). A Task
determina o perfil, e um teste fixa o conteúdo de cada versão. Nenhum perfil executa comandos, acessa
a web ou chama subagentes. As verificações são do Runner. Um diretório fora da worktree só é liberado
quando o Run precisa dele.

**Capacidades reais.** O Runner lê `opencode --version` ao iniciar e recusa versões anteriores à 2, que
não entendem esse formato. Os modelos disponíveis continuam vindo de `opencode models`.

**Camadas.** O contexto é ordenado do mais estável ao mais específico:

| Camada | Conteúdo |
| --- | --- |
| 0 `rules` | Limites da Task |
| 1 `role` | Instruções do perfil |
| 2 `project` | Projeto e commit base |
| 3 `contract` | Ticket, recorte, critérios e contratos visuais |
| 4 `evidence` | Checkpoint do Run anterior |
| 5 `on-demand` | Reservada ao que o agente busca |

**Orçamento.** O padrão é de 24.000 tokens estimados (`FACTORY_CONTEXT_BUDGET_TOKENS`). Texto já
contido em outro item é enviado uma vez. Evidência que não cabe vira páginas em arquivo, com o caminho
no prompt. Regras e contrato nunca são cortados: se não couberem, o Run termina `blocked` com os
números.

**Checkpoint.** `GET /api/runs/:id/checkpoint` devolve o estado, o motivo e o relatório verificado do Run
anterior ao Runner atribuído. Cada Run começa uma sessão nova do Harness e recebe esses fatos como
evidência, não como instrução.

**Registro.** O evento `harness.prepared` guarda perfil com hash, versão do OpenCode e estimativa por
camada, sem o texto. Os tokens medidos continuam no uso da tentativa.

## Consequências

- A estimativa usa bytes, sem tokenizador. Comparar `harness.prepared` com o uso medido mostra o erro.
- O perfil escolhe instruções e permissões, não o modelo. A seleção de modelo continua na política.
- Mudar o texto ou as permissões de um perfil exige uma nova versão.
