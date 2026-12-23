# Revisar evidências visuais contra uma referência aprovada

Ao final, um Run de interface tem capturas originais, uma Revisão visual contra a referência vigente e um aceite decidido pelo gate.

## Antes de começar

- O Orchestrator e o Runner estão no ar. Veja o [quick start local](../quick-starts/local.md).
- O projeto consumidor está cadastrado com Autonomia de escrita. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md).
- Você entende [Evidência visual](../learn/visual-evidence.md#evidencia-visual), [Referência aprovada](../learn/visual-evidence.md#referencia-aprovada), [Contrato de captura](../learn/visual-evidence.md#contrato-de-captura), [Revisão visual](../learn/visual-evidence.md#revisao-visual) e [Gate de aceite visual](../learn/visual-evidence.md#gate-de-aceite-visual).

## 1. Registre a Referência aprovada

Use um PNG ou JPEG de pelo menos 320×240. Use o mesmo cenário, nome de dispositivo e viewport do contrato de captura.

```sh
bun run sf -- reference add \
  --project exemplo \
  --scenario login-erro \
  --source https://design.exemplo/login \
  --source-kind prototype \
  --device desktop \
  --viewport 1280x720 \
  --file ./login-erro.png

bun run sf -- references --project exemplo
```

Registrar uma imagem diferente cria a versão seguinte. Consulte [`reference add`](../reference/cli.md#reference-add).

## 2. Crie o Run com o contrato de captura

### Libere antes o navegador do Run

Declare na política do projeto como subir a aplicação. O agente usa esse navegador para cumprir o contrato; os limites estão em [Navegador do Run](../learn/visual-evidence.md#navegador-do-run).

```json
{
  "browse": {
    "serve": { "command": "bun run dev", "url": "http://localhost:{port}" },
    "testDir": "e2e"
  }
}
```

O Runner precisa do Chromium: instale com `bunx playwright install chromium` ou indique um em [`FACTORY_CHROMIUM`](../reference/environment.md#FACTORY_CHROMIUM).

### Envie o contrato

A CLI não recebe o contrato. Envie o campo `captureContract` pela API.

```sh
curl -fsS -X POST http://127.0.0.1:4310/api/runs \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "exemplo",
    "task": "implement",
    "ticketRef": "UI-LOGIN",
    "prompt": "Mostre a mensagem de erro no login.",
    "captureContract": {
      "version": 1,
      "kind": "visual-capture-contract",
      "scenarios": [
        {
          "scenario": "login-erro",
          "device": { "name": "desktop", "viewportWidth": 1280, "viewportHeight": 720 },
          "steps": ["abrir login", "enviar senha inválida"],
          "expectedResult": "mensagem de erro visível"
        }
      ]
    }
  }'
```

Guarde o `id` da resposta.

## 3. Confira as capturas

```sh
RUN_ID=cole-o-id-do-run

bun run sf -- run wait "$RUN_ID"
bun run sf -- run show "$RUN_ID"
bun run sf -- run visual-evidence "$RUN_ID"
```

`run show` mostra o contrato e a cobertura. Para abrir a imagem original, baixe os bytes pelo identificador da captura.

```sh
curl -fsS -o captura.png \
  "http://127.0.0.1:4310/api/runs/$RUN_ID/visual-evidence/EVIDENCE_ID/original"
```

## 4. Leia a Revisão visual

O Run com contrato que termina `succeeded` agenda a revisão em um Run novo.

```sh
bun run sf -- run visual-review "$RUN_ID"
bun run sf -- run visual-review "$RUN_ID" --json
```

Cada achado traz severidade, referência e versão, dispositivo, cenário, desvio e evidência. Um veredito `findings` agenda um [Rework visual](../learn/visual-evidence.md#rework-visual).

```sh
bun run sf -- run lineage "$RUN_ID"
```

## 5. Conceda o aceite

```sh
bun run sf -- run accept "$RUN_ID" --json
```

O campo `visualReview` da resposta mostra o gate, os motivos e a ação exigida. Uma versão nova da referência ou um avanço da base torna a revisão `stale`. Veja [Obsolescência da revisão visual](../learn/visual-evidence.md#obsolescencia-da-revisao-visual). Para integrar e publicar, siga [Revisar e integrar uma entrega](revisar-e-integrar-entrega.md).

## Resultado completo

```sh
bun run sf -- reference add --project exemplo --scenario login-erro \
  --source https://design.exemplo/login --device desktop --viewport 1280x720 \
  --file ./login-erro.png

# Crie o Run com captureContract (passo 2) e exporte o id.
RUN_ID=cole-o-id-do-run

bun run sf -- run wait "$RUN_ID"
bun run sf -- run visual-evidence "$RUN_ID"
bun run sf -- run visual-review "$RUN_ID"
bun run sf -- run accept "$RUN_ID" --json
```
