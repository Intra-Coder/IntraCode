# Domain Docs

Como as skills de engenharia consomem a documentação de domínio deste repositório.

## Antes de explorar, leia

- `GLOSSARY.md` na raiz.
- ADRs em `docs/adr/` que toquem a área em que você vai trabalhar.

Este repositório usa um único contexto de domínio; não há `GLOSSARY-MAP.md` nem glossários por contexto. Se algum arquivo não existir, siga em silêncio e não crie documentos antes de uma decisão real de domínio.

## Estrutura

```text
/
├── GLOSSARY.md
├── docs/adr/
├── apps/
└── packages/
```

## Vocabulário

Ao nomear um conceito de domínio em issue, proposta de refatoração, hipótese ou teste, use o termo definido em `GLOSSARY.md`. Não troque por sinônimos que o glossário evita.

Se o conceito ainda não estiver no glossário, registre a lacuna para `/domain-modeling`; não invente linguagem nova.

## Conflitos com ADRs

Se sua proposta contradizer um ADR existente, sinalize explicitamente:

> _Contradiz o ADR-0007 (event-sourced orders), mas vale reabrir porque…_
