# Painel web em `apps/web`

O dashboard era uma string HTML de mais de duas mil linhas dentro do Orchestrator. Ele não tinha tipos,
misturava leitura com regra e só cobria parte das operações.

## Decisão

`apps/web` é uma aplicação React com Vite, compilada para arquivos estáticos que o Orchestrator serve na
mesma origem. Ela não tem servidor próprio.

- **Sem regra.** Todo controle vem de `GET /api/catalog` e envia `POST /api/operations`. Uma operação nova
  aparece no painel sem código de efeito no cliente.
- **Ao vivo.** `GET /api/stream?after=ID` entrega eventos por SSE a partir do último ID visto. O cliente
  relê os recursos afetados e não monta estado a partir dos eventos.
- **Acesso.** A página é pública na interface escutada e não contém dados. Com acesso autenticado
  ([ADR 0080](0080-acesso-autenticado-pela-tailnet.md)), toda leitura exige token, guardado só na sessão da
  aba. Escrita vinda de outra origem é recusada, e a CSP só permite conteúdo da própria origem.
- **Diff.** `GET /api/runs/:id/diff` lê os commits entregues no repositório do projeto. Sem os objetos
  locais, lê os arquivos do PR no GitHub. Segredos são redigidos.

## Forma do painel

O primeiro painel mostrava códigos internos, UUIDs e verde sem prova
([diagnóstico](../operations/2026-12-23-diagnostico-do-painel.md)). A forma atual segue os aplicativos da
Apple, como Ajustes e Saúde, por escolha do operador.

- **Frases antes de números.** O Resumo diz o que anda, o que mudou desde a última visita e o que espera a
  pessoa. Um Run aparece pelo nome do trabalho, e todo motivo é uma frase com o próximo passo.
- **Certeza visível.** `Provado`, `Só o agente diz` e `Ninguém sabe` têm o mesmo sinal em todas as telas.
  O verde fica para o que a IntraCode conferiu.
- **Azul é a pessoa.** A cor viva marca só o que ela pode acionar ou precisa responder.
- **Barra lateral** com todas as telas, que no celular vira a tela Mais. O
  [Despachante](0096-despachante.md) abre ao lado de qualquer uma.
- **Temas** Claro, Escuro e Conforto, este com tons quentes de papel. Sem escolha, vale o do aparelho. A
  escolha fica no aparelho e é aplicada antes da primeira pintura, por um arquivo próprio: a CSP não aceita
  script na página.
- **Segredos entram, não saem.** O valor é cifrado no navegador ([ADR 0094](0094-cofre-e-broker.md)). Dá
  para cadastrar e substituir; nenhuma tela lê de volta.

`bun run web:build` gera `apps/web/dist`. Sem a compilação, `/` responde 503 com essa instrução e a API
continua funcionando. `bun run test:web` prova cada fluxo em um
navegador real contra um Orchestrator real. Também percorre todas as telas nos três temas, de 320 px a
1440 px, e falha se algo passa da borda ou se o `axe-core` acha um problema. Para um fluxo só, use
`bun run --cwd apps/web e2e --only TEXTO`; `--shots PASTA` guarda as imagens.

## Consequências

- O dashboard antigo e seus testes de HTML foram removidos. O piloto verifica os mesmos fatos pela API.
- React, Vite e Playwright entram como dependências só de `apps/web`.
