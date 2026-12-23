# Navegador do Run com escopo de rede

O Contrato de captura pedia imagens ao agente, mas nenhum Perfil de agente tem shell: o Harness não
conseguia abrir a aplicação. Só fixtures cumpriam o contrato.

## Decisão

O projeto que declara `policy.browse` dá ao Run um navegador, por um servidor MCP local que o Runner
escreve na configuração do Harness:

```json
{
  "browse": {
    "serve": { "command": "bun run dev", "url": "http://localhost:{port}" },
    "origins": ["https://staging.example.com"],
    "testDir": "e2e"
  }
}
```

- **Sobe a aplicação da worktree.** O comando é da política, não do agente. `{port}` vira uma porta
  livre, para Runs da mesma máquina não colidirem.
- **Seis ferramentas:** `open`, `read`, `act`, `expect`, `capture` e `save_test`. O agente aponta
  elementos por papel, rótulo ou texto. Não há execução de JavaScript nem acesso a arquivos.
- **Captura:** `capture` tira a foto no dispositivo do cenário e escreve o manifesto do contrato. A
  validação do Runner e do Orchestrator não muda.
- **Descoberta vira teste:** `save_test` exige ao menos um `expect`, repete todos os passos em um perfil
  limpo e só então grava um teste Playwright. Só Tasks de escrita têm essa ferramenta, e ela não
  substitui um arquivo existente.

Sem `policy.browse` nada muda. Um valor inválido é recusado no cadastro.

### Escopo e segredos

- Todo o tráfego do navegador passa por um proxy do próprio servidor, que só conecta às origens do
  projeto. Interceptar dentro da página deixaria passar redirecionamentos, workers e WebSockets.
- O texto da página volta entre marcas aleatórias e com o aviso de que é dado não confiável. O Perfil
  de agente continua limitando o que uma instrução injetada conseguiria fazer.
- Cookies nunca aparecem. O que é digitado em um campo de senha é ocultado de toda resposta e vira
  `process.env.E2E_PASSWORD_N` no teste.
- Cada `open` começa com perfil limpo; nada é guardado entre Runs.

## Consequências

- O comando de `serve` executa código que o agente alterou, como os comandos de verificação. Para
  isolá-lo, use o [Sandbox](0088-sandbox-por-comando.md); a imagem precisa trazer o servidor e o
  Chromium, indicados por `FACTORY_BROWSE_COMMAND`. Sem isso, o Run segue sem navegador.
- `playwright-core` entra em `packages/browse`. O protocolo MCP, que já existia em `apps/mcp`, foi para
  `packages/tool-server` e serve aos dois.
- O teste gravado depende de `@playwright/test` e de um `baseURL` no projeto consumidor. Quem o
  aprova é a revisão da entrega, como qualquer outro código.
