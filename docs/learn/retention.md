# Retenção e expiração

## <a id="retencao"></a>Retenção

Artefatos, cópias de recuperação, resultados de Runs e áreas de recuperação crescem sem prazo. O disco acaba.

A **Retenção** define prazos por projeto para esses itens. Um item expirado vira apenas candidato de [Limpeza](context-and-recovery.md#limpeza). A [Expiração](context-and-recovery.md#expiracao) nunca autoriza descarte sozinha. As provas de propriedade, consumidores e persistência continuam valendo. Entregas em revisão ou em integração ficam protegidas.

```ts
import {
  DEFAULT_RETENTION_POLICY,
  evaluateRetentionItem,
} from "@software-factory/core";

const item = evaluateRetentionItem(
  {
    id: "artifact:report",
    kind: "artifact",
    runId: "3f1d2c9a-7b4e-4c1a-9f10-2a6b8c7d1e2f",
    owner: "factory",
    createdAt: "2026-11-01T00:00:00.000Z",
    lifecycle: "terminal",
    deliveryPersisted: true,
  },
  DEFAULT_RETENTION_POLICY,
  { now: "2026-12-20T00:00:00.000Z" },
);
console.log(item.status, item.reason); // expirable
```

O exemplo usa [`evaluateRetentionItem`](../reference/core/retention.md#evaluateRetentionItem) e [`DEFAULT_RETENTION_POLICY`](../reference/core/retention.md#DEFAULT_RETENTION_POLICY). O estado de um item é um destes:

| Estado | Significado |
| --- | --- |
| `retained` | Dentro do prazo. |
| `protected` | Dono não comprovado, recurso compartilhado ou ciclo de vida protegido. |
| `expirable` | Expirado, com todas as provas. |
| `deferred` | Expirado, mas falta uma prova. |

<details>
<summary>Detalhe: ciclo no Orchestrator e no Runner</summary>

O Orchestrator executa a limpeza por retenção em cada ciclo de reconciliação e por `POST /api/retention/cleanup`. Cada remoção grava motivo e bytes liberados. Um artefato limpo perde o conteúdo e mantém registro, checksum e metadados. O Runner varre cópias e áreas de recuperação e relata o que removeu ou preservou. Cópia sem entrega persistida, com consumidor ativo, checksum divergente ou link simbólico é preservada.

</details>

## <a id="politica-de-retencao"></a>Política de retenção

Projetos diferentes precisam guardar os mesmos itens por tempos diferentes.

A **Política de retenção** é a configuração `policy.retention.ttlSeconds` do projeto. Os padrões são 30 dias para `artifact` e `run-result`, 14 dias para `recovery-copy` e 7 dias para `recovery-area`. A configuração é parcial: o que falta usa o padrão.

```ts
import { resolveRetentionPolicy } from "@software-factory/core";

const policy = resolveRetentionPolicy({
  retention: { ttlSeconds: { artifact: 86400 } },
});
console.log(policy.ttlSeconds.artifact, policy.ttlSeconds["recovery-area"]);
// 86400 604800
```

O exemplo usa [`resolveRetentionPolicy`](../reference/core/retention.md#resolveRetentionPolicy). O cadastro do projeto recusa chave desconhecida e prazo negativo.

Para definir prazos e executar a limpeza, siga o [guia de retenção e limpeza](../guides/configurar-retencao-e-limpeza.md).
