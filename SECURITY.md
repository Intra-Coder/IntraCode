# Segurança

## Relatar uma vulnerabilidade

Use o [relato privado do GitHub](https://github.com/Intra-Coder/IntraCode/security/advisories/new).
Uma Issue, um PR ou uma discussão são públicos e expõem quem já usa a IntraCode.

Conte:

- o que alguém consegue fazer e com qual acesso inicial;
- os passos para repetir, em uma instalação local;
- o commit em que você testou.

Troque chaves e dados reais por valores de exemplo. Teste só em uma instalação sua.

## Versões com correção

Só a `main` recebe correções. Ainda não há versões lançadas.

## O que mais importa aqui

- Um agente, uma página, uma Issue ou um PR que leve ao uso ou à exposição de um segredo do
  [cofre](docs/learn/vault.md).
- Um efeito sem autorização do Orchestrator.
- Um Run que saia do ambiente descartável ou apague algo que a IntraCode não criou.
- Acesso ao painel ou à API sem token válido.
