<a id="piloto-local-de-leitura-e-entrega-de-código"></a>
<a id="limites-desta-fatia"></a>

# Visão geral

## <a id="problema"></a>Problema

Trabalho de engenharia com agentes falha quando depende de uma conversa aberta. A conversa é interrompida e o trabalho para. O contexto cresce, passa por dezenas de compactações e a retomada vira reconstrução manual. O estado real fica espalhado entre o agente, a máquina e o ticket.

A operação distribuída também cobra preço. Disco e memória se esgotam. Caches, bancos temporários e worktrees se acumulam. Reservas continuam renovadas sem execução confirmada. A produção remota cresce enquanto as integrações caem. Revisões, correções e conflitos disputam os mesmos arquivos. Evidências aparecem sem vínculo com a versão avaliada. Provedores e cotas exigem intervenção humana repetida.

```pseudo
conversa aberta
  → agente executa em uma máquina sem controle de capacidade
  → conversa cai ou contexto compacta
  → trabalho local e decisões se perdem
  → caches, worktrees e bancos temporários ficam órfãos
  → ninguém consegue dizer o que foi aprovado nem qual é o próximo passo
```

A [IntraCode](#factory) transforma cada um desses incidentes em um requisito verificável. Ela coordena o trabalho sem depender de conversa ativa. Ela reserva capacidade antes de iniciar processos. Ela preserva a entrega antes de remover recursos. Ela separa recomendação de autorização. Ela registra evidências vinculadas ao commit e à base exatos.

Este Learn ensina os conceitos em blocos do ciclo de um [Run](#run). Comece por esta página para entender o ciclo inteiro. Depois avance para capacidade, contexto, entrega, evidência visual, decisões, custo, manutenção e retenção. O [Cofre](vault.md), o [QA por intenção](qa.md) e a [conversa com a IntraCode](dispatcher.md) partem desses blocos.

## <a id="factory"></a>IntraCode

Cada projeto consumidor tem domínio, regras e repositório próprios. A coordenação não pode incorporar essas regras nem substituir o rastreador de tickets ou o host Git. A IntraCode coordena trabalho de engenharia em projetos independentes, com capacidade, recuperação e aceite verificáveis.

A IntraCode recebe pedidos, agenda Tasks, escolhe Runners, executa em ambientes descartáveis, verifica entregas e limpa o que criou. As regras de domínio continuam no projeto consumidor. Os invariantes de autoridade, persistência e limpeza vivem na IntraCode.

```text
Projeto consumidor             IntraCode
  regras de negócio      →     coordenação de Runs
  código e tickets       ←     artefatos, provas e auditoria
  branch dev             ←     integração autorizada
```

O [PRD](../../PRD.md) descreve o produto completo. O [GLOSSARY](../../GLOSSARY.md) fixa os termos usados aqui.

## <a id="task"></a>Task

Sem um tipo de trabalho, cada pedido vira um caso único. As regras de admissão, execução e aceite divergem entre pedidos parecidos. Uma **Task** é o tipo de trabalho repetível, como implementar ou revisar uma mudança.

A IntraCode cataloga dez tipos de Task. Cada tipo tem gatilho, resultado esperado e próximo passo próprios. O tipo de Task orienta o mínimo de autonomia, as verificações exigidas e a seleção de modelo e esforço. A API pública representa o tipo com [`TaskKind`](../reference/core/types.md#TaskKind).

```text
explore               → diagnóstico, fontes e incertezas
decompose             → recortes, dependências e critérios de prontidão
implement             → commit e PR em rascunho
automated-review      → aprovação ou achados estruturados
rework                → correção do commit revisado
integration-validation → composição validada contra a base atual
retro                 → proposta de melhoria a partir de entregas reais
ratchet               → dívida delimitada reduzida em PR pequeno
qa                    → jornada de uma pessoa na aplicação, com evidência
dispatch              → resposta a uma mensagem, com comandos propostos
```

Cada Task executada vira um [Run](#run). O tipo de Task acompanha o Run até o encerramento.

## <a id="trigger"></a>Trigger

Sem um evento registrado, não se sabe por que um trabalho começou. Também não há como impedir que o mesmo evento crie dois Runs. Um **Trigger** é o evento que inicia um [Run](#run).

O Trigger guarda identidade estável, origem, autor e vínculo com o [Run](#run). A mesma identidade observada duas vezes não cria outro Run. O evento pode vir de uma Issue do GitHub, de um comando humano, de uma decisão humana ou de uma automação. O Trigger não carrega efeitos: ele registra o fato que pede trabalho.

```text
acme/exemplo#42:labeled:9f2c8a → Trigger aceito → Run criado
acme/exemplo#42:labeled:9f2c8a → Trigger deduplicado → Run existente
```

O Trigger leva à criação de um [Run](#run). A origem dos Triggers e as filas são detalhadas em [Triggers, filas e manutenção](queues-and-maintenance.md#triggers-github).

## <a id="run"></a>Run

Sem uma execução com começo e fim, não há como reservar capacidade, recuperar uma queda ou provar uma entrega. Um **Run** é a execução de uma Task em um [Runner](#runner), do Trigger ao encerramento.

O Run tem identidade própria, estado persistido, requisitos, tentativas, artefatos e eventos. O estado pertence ao conjunto [`RunStatus`](../reference/core/types.md#RunStatus): `queued`, `assigned`, `running`, `blocked`, `succeeded`, `failed`, `cancelled` ou `expired`. Um Run bloqueado termina. Quando precisa de decisão humana, ele não espera dentro do processo; a resposta cria outro Run.

```ts
import { isActiveRunStatus, isTerminalRunStatus } from "@software-factory/core";

const emAndamento = isActiveRunStatus("running");
const encerrado = isTerminalRunStatus("blocked");
console.log(emAndamento, encerrado);
```

O Run usa a capacidade de um [Runner](#runner). O [Orchestrator](#orchestrator) acompanha o Run até o encerramento.

## <a id="runner"></a>Runner

Uma máquina pessoal não pode receber trabalho sem controle de capacidade, isolamento e limpeza. Um **Runner** é a máquina cuja capacidade é usada por um Run em um ambiente descartável.

O Runner se cadastra com tipo, perfil, capacidades, margens e limitações de medição. Ele envia heartbeat e mede CPU, carga, memória, swap, disco, rede, energia, temperatura, dependências e processos quando disponível. O Runner cria uma worktree fora do checkout principal do projeto. Ele executa um Run por vez em ambiente descartável e registra inventário próprio para provar o que criou.

```text
Runner pessoal     → compartilha a máquina com outros usos e aplica margens maiores
Runner dedicado    → oferece capacidade exclusiva para a IntraCode
Runner temporário   → declara capacidade limitada e temporária
```

O Runner executa o [Harness](#harness) dentro do ambiente descartável. O [Orchestrator](#orchestrator) seleciona o Runner e reserva a capacidade antes de confirmar a execução.

## <a id="harness"></a>Harness

Trocar de agente ou de provedor não pode mudar a autoridade nem espalhar regras pelo código. Um **Harness** é o ambiente de execução do agente que oferece acesso a um ou mais provedores e modelos.

O OpenCode é o primeiro Harness. A IntraCode escolhe provedor, modelo e esforço antes da tentativa e entrega essa combinação ao Harness. O Harness produz resultado, relatório e registro de uso estruturado. Ele não autoriza efeito, não decide política e não controla limpeza. Declarações textuais do Harness não comprovam verificações.

```json
{
  "harness": "opencode",
  "spec": "opencode-go/deepseek-v4.1-flash#low",
  "outcome": "succeeded"
}
```

O [Runner](#runner) controla o ambiente onde o Harness executa. O [Orchestrator](#orchestrator) permanece a autoridade sobre o que pode acontecer.


## <a id="perfil-de-agente"></a>Perfil de agente

Sem um papel definido, todo Run recebe as mesmas instruções e permissões. Um **Perfil de agente** reúne, com versão, as instruções e as permissões mínimas de um papel: `architect`, `implementer`, `reviewer`, `qa` ou `researcher`.

A Task determina o perfil, e o Runner o entrega como agente nativo do OpenCode. Só `implementer` edita arquivos; nenhum executa comandos. O evento `harness.prepared` registra o perfil exato de cada tentativa. A API pública expõe [`agentProfileForTask`](../reference/core/agent-context.md#agentProfileForTask).

```json
{
  "profile": "implementer@1+3f9ac01b77de",
  "harnessVersion": "2.5.0",
  "context": { "budgetTokens": 24000, "estimatedTokens": 812 }
}
```

## <a id="orchestrator"></a>Orchestrator

Se a coordenação vive na conversa ou na memória de um agente, uma queda apaga o estado. Dois agentes podem executar o mesmo trabalho. Um **Orchestrator** é o componente que recebe Triggers, seleciona Runners e acompanha Runs até o encerramento.

O Orchestrator é a autoridade persistente. Ele guarda projetos, Runners, Runs, atribuições, artefatos e eventos no PostgreSQL. Ele aplica políticas, reserva capacidade, registra auditoria e decide transições. Reiniciar o processo com o mesmo banco recompõe o estado sem coordenação em memória.

```text
Trigger → fila → seleção de Runner → Oferta → Run → entrega → Limpeza
                ↑                          ↓
           PostgreSQL como fonte de verdade e auditoria
```

Toda a Learn detalha uma parte desse ciclo. O Orchestrator aparece em todas as páginas seguintes.

## <a id="classificador"></a>Classificador

Sem caracterizar o ticket, a IntraCode não sabe se o trabalho pede modelo econômico, esforço alto ou mais contexto. Um **Classificador** é o componente que caracteriza o trabalho de um ticket e as necessidades de cada Task para orientar a seleção de recursos.

O Classificador é determinístico e multidimensional. Ele avalia complexidade, escopo, risco, ambiguidade, especialização, contexto, ferramentas, recursos, verificabilidade e reversibilidade. Regras determinísticas vêm antes de qualquer modelo. A saída recomenda tier e esforço para a Task. A API pública expõe [`classifyTicket`](../reference/core/decisions.md#classifyTicket).

```ts
import { classifyTicket } from "@software-factory/core";

const classification = classifyTicket({
  title: "Investigar falha intermitente no cálculo de pedidos",
  body: "O erro aparece em produção e envolve banco e concorrência.",
  labels: ["bug"],
});
console.log(
  classification.recommendedModelTier,
  classification.recommendedEffort,
  classification.risk,
);
```

A classificação alimenta a seleção de recursos e o [Modelo de decisão](#modelo-de-decisao). Ela não autoriza escrita, integração nem publicação.

## <a id="modelo-de-decisao"></a>Modelo de decisão

Algumas escolhas envolvem ambiguidade que regras fixas não capturam. Delegar autoridade a um modelo quebraria a garantia de política. Um **Modelo de decisão** é um modelo que responde a perguntas delimitadas sobre uma situação para subsidiar o Orchestrator.

O Modelo de decisão recomenda; ele não decide nem autoriza efeito. A saída é uma [Recomendação](decisions.md#recomendacao) estruturada com alternativa, confiança e justificativa curta. Ela é sempre advisory e nunca autoriza efeito por si só. O [Orchestrator](#orchestrator) aplica política, autonomia e limites sem depender de IA generativa.

```json
{
  "recommendedAlternative": "standard",
  "confidence": 0.72,
  "justification": "Complexidade média e risco baixo.",
  "advisoryOnly": true,
  "authorizesEffect": false
}
```

Na visão geral, o Modelo de decisão ajuda a escolher tier e esforço. Veja [Modelos de decisão e fallback](decisions.md#definicao-de-modelo-de-decisao), [Fallback](decisions.md#fallback) e [Taxonomia de Fallback](decisions.md#taxonomia-de-fallback).

## Por onde continuar

As páginas seguintes seguem o ciclo do Run, com profundidade crescente:

- [Capacidade e admissão](capacity.md#estagio-de-capacidade): como a IntraCode mede, escolhe e reserva capacidade antes de iniciar processos.
- [Contexto, recuperação e limpeza](context-and-recovery.md#contexto-por-run): como o trabalho é preservado, retomado e descartado com segurança.
- [Autonomia, entrega e revisão](delivery.md#autonomia): como a política autoriza, a revisão verifica e o aceite classifica entregas.
- [Evidências visuais, referências e revisão visual](visual-evidence.md#evidencia-visual): como uma entrega de interface é comprovada pela imagem.
- [Modelos de decisão e fallback](decisions.md#definicao-de-modelo-de-decisao): como modelos recomendam sem autorizar e como falhas são classificadas.
- [Missões, custo e métricas](cost-and-metrics.md#missao): como o gasto e a vazão são medidos por resultado.
- [Triggers, filas e manutenção](queues-and-maintenance.md#triggers-github): como eventos entram, a fila respira e a manutenção acontece.
- [Retenção e expiração](retention.md#retencao): por quanto tempo o que foi persistido é guardado.

Para colocar um Run local de pé, comece pelo [Quick start local](../quick-starts/local.md). Para os passos de uma tarefa, use os Guides. Para cada export público, use a Reference.
