# Cenários A–P — 23/12/2026

Evidência de cada cenário do mandato de conclusão, executada em Linux com PostgreSQL 18.

Sem argumentos, `bun run test:pilot` roda os cinco primeiros grupos; `sandbox` pede Docker e `browse` pede Chromium.

O piloto usa Orchestrator, Runner, Git e PostgreSQL reais. O **Harness é um programa de teste** que responde como o OpenCode, e o GitHub é um servidor local. Nenhum modelo pago respondeu nesta validação.

## Como repetir

| Prova | Comando | Resultado |
|---|---|---|
| Gate | `bun run check` | 1.423 testes, 0 falhas |
| Piloto | `bun run test:pilot resources capacity review decisions proposals sandbox browse` | 7 de 7 grupos, em execuções completas seguidas |
| Painel | `bun run test:web` | 11 jornadas em Chromium |
| Instalação | `tools/release/smoke/run.sh` | `smoke ok` em 86 s |

## Cenários

| | Cenário | Evidência | Estado |
|---|---|---|---|
| A | Do planejamento à entrega | Grupo `proposals`: conversa, Spec, Issues, despacho e PR por Recorte | Provado com Harness de teste |
| B | Dois Runners em paralelo | Grupo `proposals`: dois processos entregam dois PRs, e cada Run só termina depois de ver o outro começar | Provado em uma máquina |
| C | Recuperação | Grupo `resources`: queda do Runner, do Orchestrator e do host, sem perder trabalho | Provado |
| D | Feedback de revisão vira Rework | Grupo `review`: comentário no PR vira novo commit no mesmo PR e nova revisão | Provado com Harness de teste |
| E | Sandbox efêmero | Grupo `sandbox`: isolamento, limites de memória e disco, queda e coleta de órfãos em Docker real | Provado |
| F | Governança e segurança | Fencing, autorização de autores, redação e aprovação humana nos grupos `capacity`, `review` e `decisions` | Provado |
| G | Instalação e operação | Ubuntu limpo com systemd: instalar, atualizar, desfazer versão quebrada, voltar e reiniciar | Provado no Linux; `launchd` só validado como arquivo |
| H | Navegador e Playwright | Grupo `browse`: escopo de endereço, captura e geração de teste com Chromium real | Provado |
| I | Tailnet | `access.test.ts`: identidade do Tailscale Serve, tokens, rotação e recusa de exposição | Só testes; sem Tailnet real |
| J | Otimização de CI | Reaproveitar a checagem de tipos: −27,2% de tempo de Runner. Rodar menos testes foi recusado e gerou um Run que desfaz | Provado no `check` local |
| K | FinOps | `cost-model.test.ts`, `costs.test.ts`, orçamento e cotas no grupo `decisions` | Provado com custos de teste |
| L | Skills | Grupo `browse`: versão e checksum no Run, permissão por projeto. `sf skill check` aceita as duas do repositório | Provado |
| M | Dependências | `bun run deps:check` no gate: versões exatas, lockfile e árvore | Provado; o Renovate está configurado, mas depende do app instalado |
| N | A IntraCode como projeto | Grupo `review`: revisão independente, aprovação humana e recusa de Trigger recursivo; `self-maintenance-admission.test.ts` | Provado com Harness de teste |
| O | Recortes e DAG | `work-graph.test.ts` e grupo `proposals`: ciclo recusado, bloqueado nunca ofertado, ordem pelo caminho crítico | Provado |
| P | Contexto | `agent-context.test.ts` e `checkpoint.test.ts`: orçamento por camada, páginas, recusa e retomada sem o histórico | Provado; economia com modelo real não medida |

## O que depende de fora

| Item | Como desbloquear |
|---|---|
| Run com modelo real (A, D, K, N, P) | Em um Runner com OpenCode 2 autenticado, registre um projeto descartável e rode `bun run sf run create --project ID --task explore --ticket SMOKE-1 --prompt "Mapeie o projeto" --wait` |
| Tailnet real (I) | Siga [Expor na Tailnet](../guides/expor-na-tailnet.md) no host do Orchestrator e abra o painel de outro dispositivo. ACLs e Grants não mudam |
| Runners em máquinas diferentes (B) | `bun run release install --role runner` em uma segunda máquina, com o token dela |
| `launchd` (G) | `bun run release install --role runner` e `bun run release status` em um Mac |
| Renovate (M) | Instale o [app do Renovate](https://github.com/apps/renovate) neste repositório; ele lê o `renovate.json` |
