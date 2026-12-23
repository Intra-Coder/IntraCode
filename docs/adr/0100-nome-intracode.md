# ADR 0100: O produto se chama IntraCode

**Status:** aceito em 23/12/2026.

## Contexto

O projeto nasceu como Software Factory e passou a ser público, em `Intra-Coder/IntraCode`, com outro
nome.

## Decisão

- **IntraCode** é o nome no painel, na CLI, nos commits do sistema e na documentação. O gênero é
  feminino: "a IntraCode autoriza".
- Os identificadores técnicos continuam os mesmos: pacotes `@software-factory/*`, variáveis
  `FACTORY_*`, serviços, diretórios e o banco. Trocá-los exigiria migrar cada instalação e não muda
  nada para quem usa.
- A regra de automanutenção do [ADR 0063](0063-politica-automanutencao-revisao-humana.md) reconhece
  `Intra-Coder/IntraCode` e o nome antigo, `software-factory`. Um projeto já cadastrado com o nome
  antigo continua exigindo aprovação humana.

## Consequências

- Quem lê o código encontra dois nomes: o do produto e o dos identificadores.
- O histórico anterior, as Issues e os PRs ficam em um repositório privado. Números de Issue citados
  na documentação antiga se referem a ele.
