# Spec construída em conversa e despachada por versão

Uma pessoa precisava escrever a Issue antes de a IntraCode decompor o trabalho, e as decisões do
planejamento ficavam fora do Orchestrator.

## Decisão

Uma **Spec** reúne objetivo, decisões, critérios testáveis, itens fora do escopo e perguntas abertas.
Cada mensagem de uma pessoa cria um Run `decompose` com o perfil `architect`, que só tem ferramentas
de leitura. O Run devolve a resposta, a Spec inteira e os Recortes no mesmo artefato `decomposition`.

**Um Run por mensagem.** O Run não espera a próxima mensagem. A mensagem seguinte cria outro Run, que
recebe a versão atual da Spec e a última resposta. O histórico não é reenviado: o que foi combinado
precisa estar na Spec, então o contexto não cresce com a conversa.

**Versão.** A resposta válida à mensagem N é a versão N. Uma pessoa aprova a versão que leu, pelo
número. Pergunta aberta impede a aprovação. Depois de aprovada, a Spec não muda; outro plano é outra
Spec.

**Efeitos.** São três Operações estruturadas, iguais no painel, na CLI, na API e no MCP:

| Operação | Efeito |
| --- | --- |
| `discuss-spec` | cria o Run do arquiteto |
| `publish-spec` | aprova e cria uma Issue com uma sub-Issue por Recorte |
| `dispatch-spec` | aprova, cria a Missão da Spec e um Run Implement por Recorte |

O despacho usa `create-trigger` para cada Recorte, então autonomia, modelos permitidos, admissão e
auditoria são as mesmas de um Run avulso. A ordem vem do [grafo de trabalho](0081-grafo-de-trabalho-na-fila.md):
todos os Runs entram na fila e o Recorte bloqueado espera.

**Recortes de versões não aprovadas** ficam guardados como proposta e não entram no grafo de trabalho.

## Consequências

- Publicar ou despachar de novo continua de onde parou. Se o Orchestrator cair entre criar a Issue
  principal e gravar o número dela, a repetição cria outra Issue.
- Um Run do arquiteto sem Spec válida não gera versão; a pessoa envia a mensagem de novo.
- O texto do arquiteto não autoriza nada. A aprovação é de uma pessoa e fica na operação.
