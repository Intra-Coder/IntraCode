# IntraCode — Product Requirements Document

**Status:** decisões confirmadas; primeira versão executável em 17/12/2026.
**Repositório:** `Intra-Coder/IntraCode`.

Este documento define o produto-alvo. Consulte o [plano](docs/implementation-plan.md) para o
estado de implementação e o [ADR 0005](docs/adr/0005-piloto-seguro.md) para operar o piloto.

## 1. Visão

A IntraCode coordena trabalho de engenharia entre agentes, modelos e máquinas de forma persistente, auditável e recuperável. Ela deve entregar mudanças aceitas sem depender de uma conversa ativa, sem desperdiçar capacidade e sem deixar trabalho ou infraestrutura órfãos.

Um projeto consumidor é a primeira prova de operação. Ele continua sendo a fonte das regras do seu domínio; a IntraCode apenas coordena o trabalho e preserva as referências necessárias.

## 2. Problema

Três sessões de orquestração em um projeto consumidor expuseram falhas de operação distribuída:

- o trabalho parou porque a conversa principal foi interrompida;
- o disco e a memória esgotaram;
- caches, bancos temporários e worktrees se acumularam;
- reservas foram renovadas sem confirmação de execução;
- a produção remota cresceu enquanto as integrações caíram;
- revisões, correções e conflitos disputaram os mesmos arquivos;
- evidências foram apresentadas com resolução inadequada;
- 56 compactações transformaram a retomada em reconstrução manual;
- provedores e cotas exigiram intervenção humana repetida.

O produto deve transformar cada um desses incidentes em um requisito verificável. O mapa completo está em [docs/incident-map.md](docs/incident-map.md).

## 3. Objetivos

1. Operar sem conversa ativa: o Orchestrator continua o trabalho mesmo quando nenhum agente de IA está conversando com uma pessoa.
2. Entregar mais trabalho aceito por hora e por custo, não apenas iniciar mais runs.
3. Impedir degradação por disco, memória, CPU, cota ou rede.
4. Preservar trabalho antes de limpar qualquer recurso.
5. Selecionar runner, harness, provedor, modelo e esforço por task e por disponibilidade.
6. Manter revisão independente, evidências vinculadas ao commit e autorização explícita.
7. Deixar rastro suficiente para explicar cada decisão operacional.

## 4. Não objetivos

- Não incorporar regras de domínio dos projetos consumidores ao núcleo da IntraCode.
- Não substituir GitHub Issues como ticket tracker nem GitHub como git host.
- Não automatizar a promoção de `dev` para `main` nos projetos consumidores.
- Não tratar saída de modelo como prova de conclusão.
- Não remover recursos de propriedade desconhecida ou compartilhados.
- Não escolher modelos apenas por benchmark externo ou quantidade de tokens.

## 5. Serviços e produtos

| Slot | Produto inicial | Observação |
|---|---|---|
| Ticket tracker | GitHub Issues | Interface humana principal, com labels e comentários |
| Ticket source | Feedback, monitores e auditorias | Entrada deduplicada por identidade estável |
| Git host | GitHub | Branches, PRs, reviews e checks |
| Orchestrator | TypeScript + PostgreSQL | Serviço persistente, sem depender de conversa |
| Runner | Máquinas macOS e Linux, pessoais ou dedicadas, e ambientes temporários | Agente local de capacidade, inventário e limpeza |
| Harness | OpenCode SDK/CLI | Primeiro harness; outros podem ser integrados direto |
| Julgamento | Regras + Jev + OpenAI Decisions + Gemini Decisions | Recomendação separada da autorização |
| Observability platform | API, dashboard local e logs estruturados | Pode evoluir para produto externo sem mudar o contrato |

## 6. Modelo de domínio

Os termos canônicos estão em [GLOSSARY.md](GLOSSARY.md). Em especial:

- **Task** é o tipo de trabalho; **Run** é uma execução de uma Task em um Runner.
- **Entrega persistida** é um resultado que pode ser recuperado sem o Runner original.
- **Revisão independente** é feita por quem não produziu nem corrigiu a versão.
- **Modelo de decisão** recomenda; o Orchestrator aplica políticas e autoriza.

## 7. Decisões confirmadas

| Rodada | Decisões | Resumo |
|---|---|---|
| 1 | Q1–Q10 | Projeto independente, Orchestrator determinístico, autonomia por projeto, limpeza segura, otimização por entrega aceita e automanutenção |
| 2 | Q11–Q26 | OpenCode como harness principal, classificação multidimensional, fallback por causa, capacidade reservada, perfis de máquina, inventário e recuperação |
| 3 | Q27–Q39 | Modelos de decisão versionados, observação antes de ativação, revisão independente, hierarquia limitada, dependências, controle de WIP e retrospectiva |
| 4 | Q40–Q56 | Dashboard, API/CLI/MCP, central de decisões, memória e skills, evidências, isolamento, stack própria, instalação simples e implementação em cinco versões |

### Regras estruturais

- A IntraCode pode rodar em máquinas pessoais e dedicadas, com perfis e margens distintos.
- Autonomia é configurada por projeto, branch e natureza da alteração. O piloto no projeto consumidor opera no nível 2; a promoção para `main` continua humana.
- Nenhum fallback pode contornar privacidade, permissões, qualidade ou orçamento.
- Uma mudança na própria IntraCode exige revisão humana e não pode disparar recursivamente outra autocorreção.
- O Orchestrator continua funcionando sem IA generativa: regras determinísticas resolvem o que for possível.

## 8. Ciclo de uma missão e estados de cada Run

```text
Trigger
  → qualificação e classificação
  → verificação de dependências e recursos
  → reserva e escolha da combinação
  → execução em Runner
  → verificação de artefatos
  → entrega persistida e liberação dos recursos exclusivos sem consumidores
  → revisão independente
  → correção ou aceite
  → integração autorizada
  → limpeza dos recursos compartilhados já liberados
```

Estados mínimos: `queued`, `assigned`, `running`, `blocked`, `succeeded`, `failed`, `cancelled`, `expired`.

Regras:

1. Um Run nunca espera por um humano dentro do processo: quando precisa de decisão, termina como `blocked`; a resposta gera novo trigger.
2. Um resultado sem artefatos persistidos não libera a limpeza.
3. Um Run cuja base mudou invalida as provas que dependiam daquela composição.
4. Um agente que perdeu conexão não continua escrevendo depois que outro assume a entrega.

## 9. Tasks

| Task | Trigger | Resultado | Próximo passo |
|---|---|---|---|
| Explore | Ticket selecionado | Diagnóstico, fontes e incertezas | Decompose ou Implement |
| Decompose | Ticket amplo | Recortes e dependências | Implement |
| Implement | Ticket liberado e capacidade | Commit e PR em rascunho | Automated review |
| Automated review | PR candidato | Achados ou aprovação | Rework ou humano |
| Rework | Achados delimitados | Correção e regressão | Automated review |
| Integration validation | Candidato aprovado ou `dev` avançou | Composição validada | Revisão humana/integração |
| Retro | Amostra de PR integrado | Proposta de melhoria | Revisão humana |
| Ratchet | Relógio | Dívida reduzida em PR pequeno | Revisão |
| QA | Pedido humano ou entrega corrigida | Avaliação das Intenções com evidência | Correção ou aceite humano |
| Dispatch | Mensagem de uma pessoa | Resposta e Operações propostas | Autorização humana, quando exigida |

## 10. Seleção de recursos e modelos

Antes de executar, a IntraCode responde:

> Qual combinação disponível de Runner, Harness, provedor, modelo e esforço tem maior probabilidade de produzir uma entrega aceita, dentro de prazo, orçamento e capacidade?

### Classificação multidimensional

O classificador avalia complexidade, escopo, risco, ambiguidade, especialização, contexto, ferramentas, recursos, verificabilidade e reversibilidade. Regras determinísticas vêm primeiro; modelos de decisão respondem perguntas fechadas; modelos generativos investigam ambiguidade; humanos decidem o que ultrapassa sua autoridade.

### Modelos de decisão

Interface própria, preparada para Jev, OpenAI Decisions e Gemini Decisions. Cada definição de pergunta, alternativa, limiar e versão é versionada. Antes de influenciar execução, o modelo é avaliado com casos históricos sanitizados e opera em observação.

### Fallback

Distinguir cota esgotada, modelo indisponível, limite temporário, falha de API, saturação de Runner, falha de Harness, contexto insuficiente, resultado inadequado e autorização inválida. Trocar apenas a dimensão necessária. Se não houver alternativa elegível, manter pendente e registrar o impedimento.

## 11. Capacidade, balanceamento e limpeza

### Monitoramento

Cada Runner informa, quando disponível: CPU e carga, memória, pressão e swap, disco livre e tendência, rede, energia, temperatura, dependências, processos ativos e reservas. Runners externos declaram limitações de medição.

### Admissão

```text
capacidade disponível = utilizável − consumo atual − reservas pendentes − margem
```

A reserva é feita antes de iniciar Runs concorrentes. A utilização é estimada por projeto e Task e recalibrada com o consumo real.

Estágios: `normal`, `attention`, `pressure`, `critical`, `emergency`, `recovery`.

### Propriedade e limpeza

A IntraCode só remove ou encerra o que criou e consegue identificar. Para descartar, exige:

1. propriedade comprovada;
2. ausência de consumidores ativos;
3. entrega persistida ou cópia de recuperação;
4. registro do motivo e do espaço liberado.

Recursos a inventariar: worktrees, bancos temporários, processos e descendentes, diretórios temporários, caches, navegadores, serviços locais, artefatos e ambientes externos.

A limpeza é idempotente e ocorre ao fim do Run, periodicamente e sob pressão. Caches regeneráveis têm orçamento próprio. Trabalho não persistido vai para área de recuperação e bloqueia o descarte se não puder ser verificado.

## 12. Revisão, evidências e aceite

Cada Task tem contrato de entrega. Para código, o mínimo é commit, diferencial, verificações e evidências vinculadas à versão. Para interface, capturas originais com dispositivo, dimensões, cenário e resultado esperado.

O aceite distingue:

1. Run encerrado;
2. entrega persistida;
3. entrega integrada;
4. entrega aceita;
5. entrega publicada.

Nenhuma declaração de agente substitui verificação determinística. Revisão é um Run novo, com contexto novo; quem corrige a versão não a aprova como revisor independente.

## 13. Autonomia e intervenção humana

| Nível | Autoridade |
|---|---|
| 0 | Explorar e recomendar |
| 1 | Implementar e abrir PR em rascunho |
| 2 | Revisar, corrigir e preparar integração |
| 3 | Integrar em branch autorizada |
| 4 | Publicar em ambiente autorizado |

O piloto no projeto consumidor começa no nível 2. A IntraCode pode pausar implementações e concentrar capacidade em revisões e integrações. A interface humana tem uma central de decisões e comandos em linguagem natural que geram operações estruturadas sujeitas às políticas.

## 14. Operação e auditoria

A aplicação web, API, CLI e MCP usam as mesmas operações. O histórico registra entrada, políticas, alternativas, recomendação, escolha efetiva, resultado e limpeza, sem segredos nem cadeias de raciocínio privadas.

Métricas principais: entregas aceitas, tempo até integração, aprovação na primeira revisão, runs por entrega, custo por entrega aceita, tempo em revisão e integração, regressões e incidentes de infraestrutura.

## 15. Versões

| Versão | Resultado utilizável |
|---|---|
| 0.1 | Orchestrator local, cadastro de projeto/Runner, métricas, admissão, fila, execução OpenCode, artefato e limpeza segura |
| 0.2 | GitHub Issues/PRs, múltiplos Runners, recuperação distribuída, retenção e revisão independente |
| 0.3 | Classificadores determinísticos e modelos de decisão, seleção de esforço, cotas e fallback |
| 0.4 | Evidências visuais, preparação de integração em `dev` (execução só no nível 3 ou superior) e central de decisões |
| 0.5 | Aprendizado histórico, custos, retrospectivas e automanutenção com revisão humana |

### Definição de pronto em 17/12/2026 (v0.1)

- Orchestrator persistente em PostgreSQL local e dashboard simples;
- cadastro do projeto consumidor e de um Runner local;
- leitura real de disco, memória, carga e CPU do host;
- política de admissão que recusa execução quando falta capacidade;
- Run de `Explore` em worktree isolada do projeto consumidor com OpenCode;
- artefato salvo fora da worktree e vinculado ao Run;
- limpeza da worktree após comprovar o artefato, inclusive quando o Run termina com sucesso;
- comando de inspeção mostrando o estado e o resultado real.

## 16. Critérios de aceite gerais

- [x] Um Run sobrevive à queda do processo do Orchestrator e é reconciliado na retomada
  (cenário C de [Cenários A–P](docs/operations/2026-12-23-cenarios-a-p.md)).
- [x] Capacidade indisponível produz `blocked` com motivo, sem iniciar o Harness (`bun run test:pilot`).
- [x] Entrega persistida libera recursos exclusivos; entrega não persistida bloqueia descarte
  (INC-19 e INC-20 do [mapa de incidentes](docs/incident-map.md); `packages/core/tests/core.test.ts`).
- [x] Limpeza repetida não altera recursos compartilhados nem duplica remoções
  (INC-21 do [mapa de incidentes](docs/incident-map.md); `packages/core/tests/retention.test.ts` e
  `apps/runner/src/reconcile.test.ts`).
- [x] Um fallback nunca escolhe provedor/modelo proibido pela política do projeto
  (`packages/core/tests/fallback-selection.test.ts`).
- [x] Uma revisão sempre aponta para o commit exato revisado
  ([ADR 0050](docs/adr/0050-revisao-automatizada-em-run-novo-e-vinculada-ao-commit.md);
  `packages/core/tests/review.test.ts` e `packages/core/tests/acceptance.test.ts`).
- [x] Um comando humano gera uma operação auditável e respeita a autonomia configurada
  ([ADR 0054](docs/adr/0054-operacoes-estruturadas-autonomia-e-auditoria.md),
  [ADR 0058](docs/adr/0058-decisoes-humanas-operacoes-e-auditoria.md),
  [ADR 0060](docs/adr/0060-comandos-em-linguagem-natural-como-operacoes-estruturadas.md),
  [ADR 0062](docs/adr/0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md);
  coberto por `bun run check` e `bun run test:pilot`).
- [x] Sentir pressão de CPU, memória ou disco reduz a concorrência e registra o estágio.
- [x] Um comando de status responde sem depender de conversa anterior (`bun run sf -- status`).

O mapa de incidentes contém os critérios específicos e o estado de implementação de cada um.
