# Contribuir

## Antes de escrever código

Abra uma [Issue](https://github.com/Intra-Coder/IntraCode/issues/new/choose) e espere a triagem. Uma
Issue está pronta quando recebe `ready-for-agent` ou `ready-for-human`. Correção de texto pode ir
direto para um PR.

Vulnerabilidade segue outro caminho: [SECURITY.md](SECURITY.md).

As regras do código estão em [AGENTS.md](AGENTS.md) e valem para pessoas e agentes.

## Preparar o clone

```sh
bun install
git config core.hooksPath .githooks
git config commit.template .gitmessage
```

O primeiro ajuste roda `bun run check` antes de cada push. O segundo abre o modelo de commit. Os
testes precisam de um [PostgreSQL local](docs/guides/executar-e-depurar-piloto.md#antes-de-começar).

## Abrir o PR

1. Crie um ramo a partir de `main` e abra o PR em rascunho.
2. Preencha o modelo. Um critério de aceite conta como cumprido com evidência, não com a afirmação de
   que funciona.
3. Tire do rascunho quando `Fast Gate`, `PR Gate / tests` e `PR Gate / pilot` estiverem verdes. O
   piloto é pulado quando o PR só muda documentação.

O merge é sempre decisão de uma pessoa mantenedora, com as conversas resolvidas. Um agente pode abrir
e corrigir PRs, mas não aprova nem integra.

- **Squash** para um PR comum: o título do PR vira o assunto do commit.
- **Merge commit** para promover um ramo inteiro, como `dev` para `main`.

Ao contribuir, você licencia o trabalho sob a [Apache 2.0](LICENSE).
