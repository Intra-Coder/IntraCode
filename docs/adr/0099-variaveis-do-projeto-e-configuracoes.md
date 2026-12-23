# Variáveis do projeto, contas de teste e configurações da IntraCode

A aplicação de um projeto precisa de variáveis para subir e para passar na verificação. O seed dela precisa
de contas. A própria IntraCode tem mais de cem configurações em arquivos de ambiente. Nada disso podia ser
preenchido pelo painel, e uma senha posta na política do projeto seria lida por todos.

## Decisão

### Variáveis do projeto

Servem aos **processos do projeto** que um Run inicia: `browse.serve`, `qa.commands` e
`verificationCommands`. O Harness e o prompt recebem só os nomes.

| Tipo | Onde fica | Quem lê o valor de volta |
| --- | --- | --- |
| legível | `project_variables` | qualquer pessoa com acesso |
| secreta | cofre, tipo `variable`, ambiente `test`, origem `worktree:` | ninguém |

Um nome só pode ter um dos dois tipos. Uma variável legível com cara de credencial é recusada. Nomes que
mudam como um programa roda (`PATH`, `LD_*`, `NODE_OPTIONS`, `GIT_*`, `FACTORY_*` e outros) também.

Os nomes esperados vêm do `.env.example` da branch base, e o painel mostra o que falta. Um exemplo com cara
de credencial não é mostrado.

### Entrega

A secreta segue o caminho do navegador no [ADR 0094](0094-cofre-e-broker.md), com outra ação: `process`. A
cada processo iniciado, o Runner cria uma chave descartável e pede o valor. O Orchestrator confere a
Concessão e audita; o Broker sela o valor para aquela chave. Por isso revogar vale já no próximo processo.
Se um segredo concedido for recusado, o processo não inicia.

Só existe o ambiente `test`: a IntraCode não faz deploy, então não gerencia variáveis de staging ou produção.

### Conta de teste

É uma credencial do cofre para `worktree:`, com uma nota pública opcional, como "administradora". A mesma
conta pode receber duas ações:

- `browser`: o agente entra com ela na página;
- `process`: o seed do projeto a cria, a partir de `SEED_<NOME>_USERNAME` e `SEED_<NOME>_PASSWORD`.

Não há `SEED_<NOME>_TOTP_SEED`. O ADR 0094 diz que a semente do TOTP nunca sai do Broker, e uma exceção
para testes enfraqueceria a regra para todos.

### Configurações da IntraCode

`GET` e `POST /api/factory/settings` leem e gravam os arquivos de ambiente dos serviços instalados
([ADR 0093](0093-releases-instaladas-e-automanutencao.md)). A gravação é atômica, com modo 600, e mantém
comentários e linhas desconhecidas. Um segredo nunca volta na resposta. A mudança vale no próximo início.

Uma lista fechada diz o que pode mudar. O resto aparece com o motivo:

| Só no arquivo | Por quê |
| --- | --- |
| acesso, exposição e tokens | abririam a IntraCode |
| endereços que recebem uma credencial | revelariam a chave a outro servidor |
| chave do cofre e banco | tornariam os dados ilegíveis ou os deixariam para trás |
| Sandbox, comandos e identidade do Runner | decidem o que a máquina executa |

Só uma pessoa autenticada, no painel ou na CLI, altera. Descrição e padrão são gerados da referência por
`bun run docs:settings`; grupo e permissão ficam em `apps/orchestrator/src/factory-settings.ts`.

## Alternativas

- **Pôr as variáveis no ambiente do Runner.** Todo projeto e todo agente as herdariam.
- **Guardar tudo no cofre.** Um `MODE=demo` pediria Concessão e ninguém saberia o valor.
- **Guardar as configurações da IntraCode no banco.** O endereço do banco e a autenticação são lidos antes
  dele, e haveria duas fontes.
- **Aplicar sem reiniciar.** Cada serviço lê a configuração em muitos pontos, no início.

## Consequências

- **O agente consegue ler o que os processos do projeto recebem.** O código deles é escrito pelo agente e
  roda com o mesmo usuário ou no mesmo contêiner. A ocultação cobre logs, páginas, artefatos e relatório,
  mas não impede um código que transforme o valor. Cadastre só valores de teste descartáveis.
- Uma entrega cujo diff contém um valor secreto é recusada, porque o commit não pode ser ocultado.
- Uma revisão roda `verificationCommands`. Se eles usam uma variável secreta, conceda também para
  `automated-review`.
- A alteração de uma configuração do Runner só alcança o Runner instalado ao lado do Orchestrator.
