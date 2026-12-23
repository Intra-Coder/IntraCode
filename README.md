# IntraCode

A IntraCode coordena trabalho de engenharia em projetos independentes, com capacidade, recuperação e aceite verificáveis. O Orchestrator é a autoridade persistente.

<!-- Mantenha as âncoras do README anterior: links profundos do GitHub não usam docs/redirects.json. -->
<a name="limites-desta-fatia"></a>

Os problemas que a IntraCode resolve e os conceitos básicos estão em [Visão geral](docs/learn/overview.md).

## Quick starts

- <a name="subir-localmente"></a>[Quick start local](docs/quick-starts/local.md): Orchestrator, Runner e CLI em um Run local.
- [Quick start da API HTTP](docs/quick-starts/http-api.md): ciclo de um Run pela API em loopback.
- [Quick start do MCP](docs/quick-starts/mcp.md): superfície MCP em stdio.
- [Quick start das bibliotecas](docs/quick-starts/libraries.md): uso dos pacotes como bibliotecas.

## Learn

Conceitos na ordem de aprendizado:

- [Visão geral](docs/learn/overview.md): problemas, conceitos e a IntraCode.
- [Capacidade e admissão](docs/learn/capacity.md)
- [Contexto, recuperação e limpeza](docs/learn/context-and-recovery.md)
- [Autonomia, entrega e revisão](docs/learn/delivery.md)
- [Evidências visuais, referências e revisão visual](docs/learn/visual-evidence.md)
- [Modelos de decisão e fallback](docs/learn/decisions.md)
- <a name="orçamento-cotas-uso-estimativas-seleção-e-fallback"></a>[Missões, custo e métricas](docs/learn/cost-and-metrics.md)
- [Triggers, filas e manutenção](docs/learn/queues-and-maintenance.md)
- [Cofre e integrações](docs/learn/vault.md)
- [QA por intenção](docs/learn/qa.md)
- [Conversar com a IntraCode](docs/learn/dispatcher.md)
- [Retenção e expiração](docs/learn/retention.md)

## Guides

- [Instalar, atualizar e voltar uma versão](docs/guides/instalar-e-atualizar.md)
- [Configurar projeto consumidor](docs/guides/configurar-projeto-consumidor.md)
- [Configurar orçamento e cotas](docs/guides/configurar-orcamento-e-cotas.md)
- [Configurar modelo de decisão](docs/guides/configurar-modelo-de-decisao.md)
- [Operar a central de decisões](docs/guides/operar-central-de-decisoes.md)
- [Expor o Orchestrator na Tailnet](docs/guides/expor-na-tailnet.md)
- [Isolar agentes em Sandbox](docs/guides/isolar-agentes-em-sandbox.md)
- [Guardar segredos no cofre](docs/guides/guardar-segredos-no-cofre.md)
- [Preencher variáveis, contas de teste e configurações](docs/guides/preencher-variaveis-e-configuracoes.md)
- [Avaliar uma entrega com QA](docs/guides/avaliar-com-qa.md)
- [Conectar cliente MCP](docs/guides/conectar-cliente-mcp.md)
- [Revisar e integrar entrega](docs/guides/revisar-e-integrar-entrega.md)
- [Revisar evidências visuais contra uma referência aprovada](docs/guides/revisar-evidencias-visuais.md)
- [Configurar retenção e limpeza](docs/guides/configurar-retencao-e-limpeza.md)
- [Operar Retro e Ratchet](docs/guides/operar-retro-e-ratchet.md)
- <a name="piloto-local-de-leitura-e-entrega-de-código"></a>[Executar e depurar o piloto](docs/guides/executar-e-depurar-piloto.md)

## Reference

- [Índice da referência](docs/reference/index.md): exportações públicas por pacote e módulo.
- <a name="comandos"></a>[CLI](docs/reference/cli.md): comandos e flags.
- [API HTTP](docs/reference/orchestrator.md): rotas do Orchestrator.
- [Ferramentas MCP](docs/reference/mcp.md): ferramentas da Superfície MCP.
- [Ambiente](docs/reference/environment.md): variáveis de ambiente.

## Verificação local

Para executar e verificar localmente, siga o [Quick start local](docs/quick-starts/local.md).

## Documentos de projeto

- [PRD](PRD.md): produto-alvo e critérios gerais.
- [GLOSSARY](GLOSSARY.md): termos canônicos.
- [Arquitetura](docs/architecture.md)
- [Plano de implementação](docs/implementation-plan.md)
- [Mapa de incidentes](docs/incident-map.md)
- [ADRs](docs/adr/): decisões de arquitetura.
- [AGENTS](AGENTS.md): regras para agentes no repositório.
- [Contribuir](CONTRIBUTING.md): da Issue ao merge.
- [Segurança](SECURITY.md): como relatar uma vulnerabilidade em particular.

## Licença

[Apache-2.0](LICENSE).
