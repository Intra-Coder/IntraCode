# Sandbox descartável por comando

O agente roda com o usuário do Runner: pode ler o token do GitHub, a chave SSH e outros projetos da
máquina, e consumir toda a memória. Uma worktree separa arquivos, não acesso.

## Decisão

O Runner continua no host com a autoridade, as credenciais, o Git e a entrega. Só o que não é
confiável passa por um `SandboxAdapter`: o Harness e os comandos de verificação do projeto.

```ts
interface SandboxAdapter {
  kind: string;
  check(): string | null;
  prepare(command): Promise<PreparedCommand>; // e release(), que destrói
  collect(): string[]; // restos de um processo anterior
}
```

- `native` (padrão) executa no host, sem isolamento. O projeto consumidor inicial continua assim.
- `docker` cria **um contêiner por comando** e o remove quando o comando termina.
- Um provedor de nuvem é outro adaptador. Ele precisa levar a worktree e trazê-la de volta antes de
  `release()`.

### O que o contêiner recebe

| Item | Acesso |
| --- | --- |
| Worktree, temporários e cache do Run | escrita, no mesmo caminho do host |
| Histórico Git do projeto | leitura; `config` sai sem remotos nem credenciais |
| Cache de pacotes compartilhado | leitura, com cópia própria do Run para o que ele mudar |
| Credencial do provedor de modelo | só o Harness, em leitura |
| Token do GitHub, do Runner, SSH, socket do Docker, rede do host | nada |

O contêiner roda com o usuário do Runner, sem capabilities, com a imagem em leitura e a identidade
da imagem fixada pelo digest. CPU e memória vêm dos requisitos do Run; processos têm teto de 512. O
Docker não limita disco em diretório montado: o Runner mede o diretório do Run e encerra o comando
quando ele passa do requisito.

### Por que nada se perde

A worktree fica no host. O contêiner não tem estado único, então destruí-lo não viola o
[ADR 0002](0002-persistencia-antes-do-descarte.md), e a persistência, a retenção e a recuperação não
mudam. `docker kill` do cliente não encerra o contêiner; por isso `release()` sempre o remove. Se o
Runner cair, o próximo início remove os contêineres com o rótulo dele **antes** de inspecionar os
Runs.

### Quem exige

O Runner declara `capabilities.sandbox`. O projeto exige com `allowedSandboxes: ["docker"]`; um
Runner antigo conta como `native`.

## Consequências

- O agente não faz commit, porque o Git é leitura. O Runner já fazia o commit da entrega.
- O Runner não executa mais hooks de Git do repositório, em nenhum modo. O agente pode escrever o hook,
  e ele rodaria no host com as credenciais. Checks do projeto ficam em `verificationCommands`.
- `FACTORY_PROVISION_RUN_DATABASE` não funciona com `docker`: o Runner recusa iniciar.
- O consumo de CPU e memória não é medido no contêiner. A reserva desses Runs não é recalibrada.
- A rede do contêiner é `bridge` por padrão, porque o Harness precisa do provedor. Quem precisa
  restringir destinos cria uma rede com filtro e a informa em `FACTORY_SANDBOX_NETWORK`.
