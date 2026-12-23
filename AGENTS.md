# AGENTS.md

IntraCode coordena Runs de engenharia entre agentes, modelos e máquinas. As regras de
domínio de cada projeto consumidor continuam no repositório dele.

Pacotes são módulos profundos: veja [packages/README.md](./packages/README.md) antes de adicionar ou importar um.

## Antes de mudar uma regra

- Mudança de ciclo de vida, autoridade, admissão, fallback ou critério de aceite: leia [PRD.md](PRD.md)
  e o termo afetado em [GLOSSARY.md](GLOSSARY.md).
- Mudança de limpeza, persistência ou recuperação: leia [ADR 0002](docs/adr/0002-persistencia-antes-do-descarte.md),
  [ADR 0003](docs/adr/0003-autoridade.md), [limites do piloto](docs/adr/0005-piloto-seguro.md) e os incidentes correspondentes em
  [docs/incident-map.md](docs/incident-map.md).
- Novo componente, tabela, contrato HTTP ou diretório de Runtime: leia [docs/architecture.md](docs/architecture.md)
  e registre a decisão estrutural em `docs/adr/`.
- Alteração de etapa ou prioridade: leia [docs/implementation-plan.md](docs/implementation-plan.md).

## Invariantes de execução

- O Orchestrator é a autoridade persistente; OpenCode, modelos de decisão e recomendações de IA não
  autorizam efeitos.
- Um recurso só é removido com propriedade da IntraCode comprovada, zero consumidores e entrega
  persistida verificável.
- Worktrees ficam fora do checkout principal do projeto consumidor.
- Eventos e artefatos guardam decisões, resultados e evidências. Raciocínio interno e segredos não
  entram neles.
- Um Run bloqueado termina; a resposta humana posterior cria nova execução.

## Verificação

- `bun run check` precisa ficar verde.
- Mudança no Runner ou no contrato de execução exige `bun run test:pilot`, um Run real em worktree descartável e confirmação
  de que a worktree foi removida e o checkout principal permaneceu intacto.
- Evidência dos cenários A–P: [docs/operations/2026-12-23-cenarios-a-p.md](docs/operations/2026-12-23-cenarios-a-p.md).
- A primeira fatia operacional está descrita em [docs/operations/2026-12-17-primeiro-smoke.md](docs/operations/2026-12-17-primeiro-smoke.md).

## Entrega

- Commit: siga [.gitmessage](.gitmessage).
- PR: preencha [o modelo](.github/pull_request_template.md) e abra em rascunho. O merge é de uma pessoa.
- Issue: use os campos de [.github/ISSUE_TEMPLATE/](.github/ISSUE_TEMPLATE/) como títulos `###` do corpo, também pela API,
  que não aplica o formulário nem os labels.

## Agent skills

### Issue tracker

Issues e specs vivem em GitHub Issues em `Intra-Coder/IntraCode`. Veja `docs/agents/issue-tracker.md`.

### Triage labels

Usamos os cinco labels canônicos padrão de triagem. Veja `docs/agents/triage-labels.md`.

### Domain docs

Contexto único (`single-context`): `GLOSSARY.md` na raiz e ADRs em `docs/adr/`. Veja `docs/agents/domain.md`.
