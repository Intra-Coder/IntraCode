# O primeiro corte usa um Orchestrator local e PostgreSQL

Para colocar a IntraCode operando em um projeto consumidor no mesmo dia, a v0.1 usa HTTP nativo do Bun, PostgreSQL local e um Runner que chama o OpenCode. A arquitetura mantém as interfaces de domínio e persistência separadas para evoluir para a aplicação web própria, múltiplos Runners e integração direta com GitHub sem reescrever as políticas.
