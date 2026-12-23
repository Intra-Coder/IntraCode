# Avaliar uma entrega com QA

Use quando quiser saber se uma pessoa consegue usar o que foi entregue.

## Antes de começar

- O projeto declara [`policy.browse`](configurar-projeto-consumidor.md). `serve` sobe a aplicação da worktree; `origins` lista os ambientes que o QA pode abrir.
- O Runner tem Chromium (`FACTORY_CHROMIUM`, ou a imagem do Sandbox).
- Você entende [Intenção](../learn/qa.md#intencao) e [Orçamento de atrito](../learn/qa.md#orcamento-de-atrito).

## Escrever o plano

A Spec pode trazer o plano no campo `qa`: o arquiteto o propõe na conversa e você o aprova junto. Sem Spec, escreva um arquivo:

```json
{
  "intentions": [
    {
      "id": "guardar-telefone",
      "goal": "Deixar o telefone 11 5555-0199 cadastrado na conta",
      "criteria": [],
      "start": "/",
      "path": ["abrir a conta", "digitar o telefone", "salvar"],
      "maxDeviations": 1,
      "result": [{ "text": "Telefone cadastrado: 11 5555-0199" }],
      "phone": false
    }
  ],
  "checks": [
    {
      "id": "lista-de-pecas",
      "criteria": [],
      "kind": "http",
      "method": "GET",
      "path": "/api/pecas",
      "body": null,
      "status": 200,
      "schema": { "type": "array" }
    }
  ]
}
```

`result` não pode já estar visível no início. Para verificar uma CLI, dê nome ao comando em `policy.qa.commands` e use `"kind": "command"`.

## Avaliar

Uma entrega:

```sh
bun run sf -- qa start --project shop --run RUN_ID --plan-file plano.json --reason "antes de integrar"
```

Troque `--run` por `--pr NUMERO` ou `--address https://staging.shop.test`. Sem plano nem Spec, o agente propõe as intenções. Leia-as e confirme:

```sh
bun run sf -- qa confirm ASSESSMENT_ID --project shop --reason "é isso que a loja deve fazer"
```

## Ler o resultado

```sh
bun run sf -- qa show ASSESSMENT_ID
```

Cada intenção traz o veredito, a causa e os motivos. As fotos, o vídeo, a árvore de acessibilidade, o console e a rede de cada execução ficam em `GET /api/qa/files/RUN_ID/NOME`.

**Inconclusiva** não é quase aprovada: leia o motivo. Em geral falta repetir, ou a intenção está vaga.

## Exigir antes de integrar

Com `"qa": { "required": true }` na política do projeto, a integração é recusada para uma entrega cuja última Avaliação, no mesmo commit, não terminou cumprida.

## Pedir a correção

```sh
bun run sf -- qa report ASSESSMENT_ID --project shop --reason "corrigir antes de integrar" --confirm
```

Isso cria a Issue e o Rework. A reavaliação da entrega corrigida começa sozinha, e o que foi corrigido passa a ser repetido em toda auditoria.
