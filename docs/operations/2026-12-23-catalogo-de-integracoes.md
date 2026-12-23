# Catálogo de integrações: o que foi provado

Acompanha o [ADR 0098](../adr/0098-catalogo-de-integracoes.md). Cada ação foi chamada pelo Broker, com o
valor selado e aberto como em um uso normal. O simulador Prism 5.16.0 recusa caminho, parâmetro ou
autenticação que a especificação não prevê.

| Serviço | Contra o quê | Ações | Resultado |
| --- | --- | --- | --- |
| Mailpit | servidor real, dentro de um Run | procurar e ler | passou |
| Webhook Tester | servidor real, v2.3.0 compilado do código-fonte, sem o painel dele | todas | passou |
| Stripe | simulador oficial `stripe-mock` | todas | passou |
| Sentry | especificação oficial, no Prism | todas | passou |
| Cloudflare | especificação oficial, no Prism | todas | passou |
| Hostinger | especificação oficial, no Prism | todas | passou |
| Asaas | caminhos transcritos da documentação, no Prism | todas | passou |
| instabox | trechos da especificação oficial, no Prism | todas | passou |
| homemade.dev | trechos da especificação oficial, no Prism; ela omite o formato de algumas respostas | todas | passou |

A prova também precisa saber reprovar. Sem credencial, Hostinger, Cloudflare, Asaas, Stripe, instabox,
homemade.dev e Webhook Tester responderam 401. Um caminho inexistente respondeu 404 e um parâmetro fora do limite, 422.

No Webhook Tester, um endereço criado para responder 503 respondeu 503 à aplicação, guardou o corpo com
acentos e escondeu o cabeçalho `authorization` dela. Depois de apagado, respondeu 404.

O Bun fecha em cerca de 12 s uma conexão sem resposta, também em socket Unix. Um serviço lento parecia um
Broker caído. Com `idleTimeout`, uma resposta de 14 s chegou inteira.

## O que não foi provado

- **Nenhuma conta real** de Asaas, Stripe, Sentry, Cloudflare, Hostinger, instabox ou homemade.dev foi usada. O simulador confere
  a forma do pedido, não as permissões do token nem os dados.
- A especificação do Asaas não foi baixada: o endereço dela não é alcançável do ambiente usado. O
  risco de divergência é maior nele.
- O Webhook Tester não foi usado dentro de um Run. O caminho do agente até o Broker é o mesmo do
  Mailpit, que foi.

## O que falta fornecer

| Serviço | `BLOCKED` até existir |
| --- | --- |
| Asaas | chave do sandbox, que começa com `$aact_hmlg_`, com permissão de ler e escrever cobranças |
| Stripe | chave restrita de teste, `rk_test_`, com leitura de PaymentIntents, Checkout Sessions e Events |
| Sentry | token com `event:read` e `org:read` e o nome curto da organização |
| Cloudflare | token com vencimento e leitura de Zone, DNS e Pages; escrita de DNS só em uma zona de teste |
| Hostinger | token de API com vencimento, criado para este fim |
| instabox | chave `ibk_` com os escopos `machines:read`, `machines:write` e `machines:delete`, em um workspace só para a IntraCode |
| homemade.dev | chave `hmk_` de uma conta só para a IntraCode, porque ela alcança todos os times da pessoa |

Cadastre cada um com o [guia do cofre](../guides/guardar-segredos-no-cofre.md). A chave não passa pela
conversa nem pelo repositório.
