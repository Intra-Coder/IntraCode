# Cofre selado e Broker em processo separado

O QA e as integrações precisam de credenciais, contas de teste, cookies, TOTP e certificados. Hoje um
segredo só existe como variável de ambiente de um processo. Não há concessão, prazo nem registro de
uso, e o agente que o recebesse poderia copiá-lo.

## Decisão

O cofre separa **decidir** de **abrir**:

| Parte | Faz | Consegue ler um valor? |
| --- | --- | --- |
| CLI e painel | selam o valor no aparelho de quem cadastra, com a chave pública | só o que a pessoa acabou de digitar |
| Orchestrator | guarda o valor selado, avalia a Concessão e grava cada uso | não |
| **Broker** (`apps/vault`) | tem a única chave privada; abre, usa e oculta | sim |
| Runner | leva o pedido do agente ao Orchestrator | não |
| Agente | cita integração, ação e ambiente | não |

A cifra é HPKE (RFC 9180: X25519, HKDF-SHA256, AES-256-GCM), pela biblioteca `@hpke/core`. Projeto,
ambiente, nome, tipo, integração e origens entram como dados autenticados. Trocar o destino de um
segredo no banco o torna ilegível.

### Dois caminhos de uso

- **Integração.** O Broker faz a chamada HTTP e devolve a resposta sem o segredo. O valor não sai dele.
- **Navegador.** Senha, cookie, código TOTP e certificado precisam chegar à página. O Broker sela o
  valor para a chave descartável daquele navegador, e só o entrega na origem cadastrada. A semente do
  TOTP nunca sai: sai o código.

O caminho faz parte dos dados autenticados. Um segredo de integração não pode ser pedido pelo navegador.

### Concessão

Nenhum segredo é usável só por existir. Uma pessoa concede: segredo, Task, **ações nomeadas** e prazo de
até 30 dias, ou um único Run. O Orchestrator confere, a cada uso, na mesma transação que grava a
auditoria:

1. o Run está ativo e o Runner tem a autoridade dele;
2. a Concessão vale para o projeto, a Task, o ambiente e a ação, e não venceu nem foi revogada;
3. em produção, a ação é de leitura;
4. o texto do Run não veio do GitHub, a não ser que a Concessão nomeie aquele Run.

A regra 4 e as ações nomeadas existem porque páginas, Issues e PRs são texto não confiável: ele pode
influenciar o agente, mas não aumenta o que já foi concedido nem escolhe o destino.

Conceder é uma Operação estruturada com confirmação. A superfície `mcp` é recusada, porque ali quem
pede pode ser um agente.

### Chave mestra

Um arquivo do Broker (`FACTORY_VAULT_KEY_FILE`), fora do banco e do repositório. O Broker recusa iniciar
se outro usuário puder lê-lo. Em produção, use um usuário próprio e `LoadCredentialEncrypted` do
systemd, com cópia offline. A primeira chave do arquivo é a atual; as outras só abrem valores antigos
até `sf vault rekey` selá-los de novo.

O cofre só funciona com `FACTORY_AUTH=required` ou exposição autenticada. Sem isso, qualquer processo
da máquina poderia conceder.

## Por que não um cofre pronto

| Opção | Por que não |
| --- | --- |
| OpenBao (MPL-2.0) | A melhor pronta: versões, TOTP e auditoria. Mas a parte de maior risco (concessão por Run, injeção no navegador, ocultação) continuaria nossa, com mais um serviço para atualizar e desbloquear. |
| HashiCorp Vault | Licença BSL e nenhuma vantagem sobre o OpenBao na edição grátis. |
| Infisical Agent Vault | O mais próximo do requisito. Exige Redis e cerca de 12 GB, a licença do diretório `ee/` é ambígua e não há TOTP nem certificado nos serviços HTTP. |
| 1Password, Bitwarden, Doppler | Serviço externo pago. O Doppler entrega o valor ao agente. |
| SOPS com age | Sem concessão, auditoria de uso ou TOTP. Serve para a cópia offline da chave. |

O ganho do OpenBao seria outro processo impedir que o painel e o Orchestrator leiam valores. A chave
pública dá a mesma garantia sem o serviço, e vai além: eles não veem o valor nem no cadastro.

Reavalie se houver mais de um servidor, mais de uma pessoa operando ou necessidade de credencial
dinâmica de banco ou nuvem.

## Consequências

- Perder a chave perde os valores. Não há recuperação: é preciso cadastrar de novo.
- O Broker lê todos os segredos. Quem o invade, ou é root na máquina, também.
- Não há OAuth com renovação automática. As integrações escolhidas aceitam token.
- O painel precisa de HTTPS ou `localhost`, porque o navegador só cifra em contexto seguro.
- A ocultação compara o valor e suas formas codificadas. Um serviço que devolva o segredo transformado
  de outro jeito não é coberto.
- Ameaças, controles e riscos aceitos: [modelo de ameaças](../operations/2026-12-23-modelo-de-ameacas-do-cofre.md).
