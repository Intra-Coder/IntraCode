# Preencher variáveis, contas de teste e configurações

Use este guia para dar à aplicação de um projeto o que ela precisa para subir, criar as contas do seed e ajustar a própria IntraCode. Leia antes o que é uma [Variável do projeto](../learn/vault.md#variavel-do-projeto). Os valores secretos precisam do [cofre ligado](guardar-segredos-no-cofre.md).

> O agente escreve o código que recebe esses valores, então consegue lê-los. Use só valores de teste descartáveis, nunca os de produção.

## 1. Veja o que falta

```sh
bun run sf -- env list --project loja
```

Os nomes esperados vêm do `.env.example` da branch base. O comentário acima de cada nome aparece junto.

## 2. Preencha as variáveis

Uma que todos podem ler:

```sh
bun run sf -- env set MODE --project loja --value demo --reason "modo de demonstração"
```

Uma secreta. O valor vem do terminal sem eco, da entrada padrão ou de `--file`:

```sh
bun run sf -- env set DATABASE_URL --project loja --secret
bun run sf -- vault grant DATABASE_URL --project loja --environment test --actions process --task implement --days 30 --reason "banco dos testes" --confirm
```

Conceda também para `qa` e `automated-review` se essas Tasks sobem a aplicação ou rodam a verificação. Uma concessão revogada ou vencida durante o Run impede o próximo processo de iniciar.

## 3. Crie as contas de teste

```sh
bun run sf -- vault add dona-da-loja --project loja --environment test --kind credential --username dona@example.test --note administradora --origin worktree:
bun run sf -- vault grant dona-da-loja --project loja --environment test --actions browser,process --task qa --days 30 --reason "contas do seed" --confirm
```

Com `process`, os processos do projeto recebem `SEED_DONA_DA_LOJA_USERNAME` e `SEED_DONA_DA_LOJA_PASSWORD`. Leia as duas no seed do projeto para criar o usuário. Com `browser`, o agente entra com a conta sem ver a senha. A nota diz a ele quem é a conta.

Uma semente TOTP não vai para o seed: ela nunca sai do cofre.

## 4. Ajuste a IntraCode

Em uma instalação feita com [`bun run release`](instalar-e-atualizar.md) e com `FACTORY_AUTH=required`:

```sh
bun run sf -- settings list
bun run sf -- settings set FACTORY_RECONCILE_MS --value 15000
bun run sf -- settings set FACTORY_GITHUB_TOKEN
bun run sf -- settings clear FACTORY_RECONCILE_MS
```

Um segredo é pedido no terminal, nunca em `--value`. A mudança vai para o arquivo de ambiente e vale quando o serviço reiniciar. Até lá, a lista mostra `VALE NO PRÓXIMO INÍCIO`.

As marcadas como fixas mudam só no arquivo, na máquina. São as que abrem o acesso, movem o cofre ou o banco, mandam uma credencial para outro endereço ou decidem o que a máquina executa.

## Confira

O [roteiro do cofre](guardar-segredos-no-cofre.md#confira) sobe uma aplicação com uma variável legível, uma secreta e uma conta criada pelo seed. O agente entra com ela, e o roteiro procura os valores em tudo o que a IntraCode guarda.
