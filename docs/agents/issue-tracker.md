# Issue tracker: GitHub

Issues e specs deste repositório vivem em GitHub Issues. Use o CLI `gh` para todas as operações.

## Convenções

- **Criar issue:** `gh issue create --title "..." --body "..."`.
- **Ler issue:** `gh issue view <número> --json number,title,body,labels,comments`.
- **Listar issues:** use `gh issue list --state open --json number,title,body,labels,comments` com filtros de `--label` e `--state`.
- **Sub-issues:** use `gh issue create --parent <parent>` ou `gh issue edit <parent> --add-sub-issue <child>`. Sem suporte a sub-issues, comece o corpo com `Part of #<parent>`.
- **Bloqueios:** use dependências nativas (`--blocked-by` / `--add-blocked-by`); sem suporte, registre `Blocked by: #<n>` no corpo.
- **Contar bloqueadores abertos:** `gh api repos/Intra-Coder/IntraCode/issues/<n> --jq .issue_dependencies_summary.blocked_by`.
- **Comentar:** `gh issue comment <número> --body "..."`.
- **Aplicar ou remover labels:** `gh issue edit <número> --add-label "..."` ou `--remove-label "..."`.
- **Fechar:** comente a explicação e depois execute `gh issue close <número>`.

Inferir o repositório a partir de `git remote -v`; antes de criar uma issue, confirme com `gh repo view --json nameWithOwner` quando o remoto não for claramente o repositório do usuário. Nunca criar issues em `mattpocock/skills`.

## Pull requests como superfície de triagem

**PRs como superfície de solicitação: não.** Se este repositório passar a tratar PRs externos como pedidos, altere esta linha para `sim`.

Quando estiver ativo, PRs usam os mesmos labels e estados das issues, com `gh pr view`, `gh pr diff`, `gh pr comment`, `gh pr edit` e `gh pr close`. GitHub compartilha a numeração de issues e PRs.

## Quando uma skill pedir para publicar no tracker

Crie uma issue no GitHub.

## Quando uma skill pedir para buscar o ticket relevante

Leia a issue conforme acima.

## Wayfinding

- **Mapa:** uma issue com label `wayfinder:map`, contendo Notes / Decisions-so-far / Fog.
- **Ticket filho:** sub-issue do mapa, com labels `wayfinder:<tipo>` (`research`, `prototype`, `grilling`, `task`).
- **Fronteira:** consultar sub-issues abertas sem responsável e sem bloqueador aberto.
- **Assumir:** `gh issue edit <n> --add-assignee @me`.
- **Resolver:** comentar a resposta, fechar a issue e registrar a decisão sob `## Decisions so far` no mapa.
