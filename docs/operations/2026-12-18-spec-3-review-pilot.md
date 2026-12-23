# Piloto da revisão da spec 3 — 18/12/2026

`bun run test:pilot` usa um clone descartável em diretório temporário e confirma, antes e depois
dos Runs, que o checkout principal do fixture permaneceu intacto:

- `git -C <fixture-repo> rev-parse HEAD` permaneceu igual;
- `git -C <fixture-repo> status --porcelain` permaneceu vazio;
- worktrees descartáveis ficaram fora do checkout principal;
- Runs de sucesso, bloqueio, retry/resposta humana, contexto grande demais, adulteração,
  remoção de artefato, crash/reinício e atualização de projeto mantiveram o comportamento seguro
  documentado no ADR 0011.
