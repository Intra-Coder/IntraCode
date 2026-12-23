# Despachante: uma conversa que propõe Operações

Status: aceito. O servidor e a CLI estão prontos e provados com um agente roteirizado; falta medir com um
modelo real.

O painel mostra o estado da IntraCode, mas agir exige achar a tela e o botão certos. A pessoa quer
perguntar e pedir em uma conversa que conhece todos os projetos, Runs, máquinas, custos e decisões.

## Decisão

O **Despachante** é um agente que responde perguntas sobre a IntraCode e transforma pedidos em
[Operações](0054-operacoes-estruturadas-autonomia-e-auditoria.md) do catálogo. Ele pede; o
Orchestrator decide.

**Um Run por mensagem**, como na [Spec](0085-spec-por-conversa.md). O Orchestrator não chama modelos.
A Task `dispatch` usa um perfil sem nenhuma ferramenta: o agente só tem a mensagem, as últimas
respostas da conversa e um retrato da IntraCode montado pelo Orchestrator.

**O retrato não leva texto de terceiros.** Ele traz identificadores, Tasks, estados, motivos em
código, prazos e custos. Título e corpo de Issue, comentário, página e saída de agente ficam fora,
porque poderiam trazer instruções. O único texto livre que pode virar comando é o da pessoa.

**A resposta** é um objeto com o texto, as fontes citadas e até cinco comandos. O Orchestrator recusa
o comando que não está na lista permitida ou que cita algo ausente do retrato, e mostra o motivo. Com
mais de cinco, a resposta inteira é recusada. O rótulo de cada comando é escrito pelo Orchestrator, a
partir do que será executado, e não pelo agente.

**Quem autoriza.** Cada comando passa pela mesma camada de Operações, com a pessoa como ator, a
política do projeto e a auditoria. O texto do agente entra só como recomendação.

| Comando | O que acontece |
| --- | --- |
| O catálogo não pede confirmação (criar Run, redirecionar, repetir, pedir Rework, mudar dependência) | executa se a autonomia do projeto permitir |
| O catálogo pede confirmação (cancelar, pausar, retomar, integrar, publicar) | espera a pessoa, no mesmo cartão da conversa |
| Aprovar decisão, confirmar QA, conceder segredo, promover para `main` | nunca é proposto; só a pessoa faz, na tela própria |

## Alternativas

- **Interpretar por regras**, como nos [comandos em linguagem natural](0060-comandos-em-linguagem-natural-como-operacoes-estruturadas.md):
  continua disponível, mas não responde perguntas nem divide um pedido entre vários Runs.
- **Dar as ferramentas do MCP ao agente:** ele agiria antes de o Orchestrator comparar o pedido com o
  retrato, e a leitura traria texto de terceiros.

## Consequências

- A resposta leva o tempo de um Run e consome o orçamento do projeto em que a conversa está.
- Sem Runner disponível, a mensagem é recusada na hora: um pedido guardado poderia agir horas depois.
- O retrato tem até 40 Runs, os ativos primeiro. O Despachante não alcança um Run mais antigo.
- Um comando interrompido no meio aparece como recusado e pede conferência no Run, porque o efeito pode
  ter acontecido.
- O Harness ainda pode ler o `AGENTS.md` da worktree do projeto. Ele vem do commit base, revisado como
  código, e nenhuma ferramenta deixa o agente ler outro arquivo.
- Uma pergunta sobre o conteúdo de uma Issue não é respondida: o Despachante aponta para ela.
