# Catálogo de integrações pela API oficial, com ações fechadas

O QA precisa receber webhooks, conferir cobranças, ler erros e saber por que um deploy falhou. Os
serviços oferecem servidor MCP, CLI e API. Os dois primeiros parecem prontos para um agente, mas
decidem por nós o que ele alcança.

## Decisão

Cada serviço é uma entrada em `packages/integrations`, e o Broker do [ADR 0094](0094-cofre-e-broker.md)
chama a **API oficial** dele. Uma entrada declara para que serve, qual segredo usa, onde o serviço
atende em cada ambiente e uma lista fechada de ações, cada uma com efeito, custo e exposição.

| Serviço | Ações | Segredo |
| --- | --- | --- |
| Mailpit | procurar, ler e apagar e-mails | usuário e senha |
| Webhook Tester | criar endereço, ler o que chegou, apagar | usuário e senha |
| Asaas | listar e ler cobranças; simular pagamento no sandbox | chave de API |
| Stripe | ler pagamentos, checkout e eventos | chave de API |
| Sentry | procurar erros, ler a última ocorrência | token |
| Cloudflare | ler zonas, DNS, deploys e registro; criar e apagar DNS | token |
| Hostinger | ler domínios, DNS, sites, servidores e assinaturas | token |
| homemade.dev | listar, criar e apagar máquina; executar comando | chave de API |
| instabox | listar, criar e apagar máquina, também Android; executar comando | chave de API |

### Por que não o MCP nem a CLI de cada serviço

- O MCP da Cloudflare tem uma ferramenta `execute` que faz qualquer chamada. A classificação em
  leitura, escrita e destrutiva deixaria de existir, e só o escopo do token limitaria o agente.
- O MCP e a CLI da Hostinger usam um token com **todas** as permissões do dono, inclusive compras.
- Uma CLI precisa do token no processo que o agente controla. O modelo passaria a poder lê-lo.

### Regras novas

1. **Aprovação por Run.** Uma ação que gera custo, muda o que está exposto na internet ou destrói dados
   fora do ambiente `test` só vale com Concessão que nomeia aquele Run. Uma Concessão para a Task
   inteira aprovaria algo que ninguém viu.
2. **Destino por ambiente.** Quando o serviço tem endereço conhecido, o cadastro recusa outro. A
   exceção é um simulador nesta máquina, só em `test`.
3. **Chave de produção não entra como teste.** O Broker recusa, fora de produção, uma chave que não tenha
   o formato de teste do Stripe ou do Asaas. Um formato desconhecido também é recusado.
4. **A resposta é uma lista de campos.** Serviços devolvem segredos no meio dos dados: o Cloudflare
   Pages traz as variáveis de ambiente do projeto, o Stripe traz `client_secret` e o Sentry traz os
   cookies da pessoa. Cada leitura copia só os campos nomeados.

5. **Máquina externa sempre tem prazo.** O catálogo envia de 1 a 120 minutos, 30 por padrão, e o serviço
   apaga a máquina mesmo que o Run pare no meio. Ela nasce sem os segredos da conta e com uma etiqueta da
   IntraCode; a lista só mostra as etiquetadas.

### O que ficou de fora de propósito

- **Escrita na Hostinger.** O token não tem escopo, e gravar DNS substitui a zona.
- **Leituras da Hostinger que revelam segredo:** código de transferência do domínio, link do
  phpMyAdmin e chaves do AI Router. São `GET`, mas não são inofensivas.
- **Estorno e criação de cobrança.** O QA cria a cobrança pela aplicação, que é o que está em teste.

## Sandboxes externos comparados ao Docker

Comparação com o Sandbox do [ADR 0088](0088-sandbox-por-comando.md). Preços vistos em 23/12/2026 nas
páginas e buscas dos serviços; confirme antes de contratar. Nenhum foi testado.

| Opção | Isolamento | Preço | O que muda |
| --- | --- | --- | --- |
| **Docker (atual)** | contêiner, kernel do host | zero | a worktree fica no host, então destruir não perde nada |
| [homemade.dev](https://docs.homemade.dev/sandboxes) | máquina virtual | 25 h/mês grátis, 1 por vez; Pro US$ 20/mês com US$ 20 de crédito, de US$ 0,012 a US$ 0,18 por hora | regras de rede por destino, regiões `eu` e `us`; portas públicas por padrão; a chave age como a pessoa em todos os times dela |
| [instabox](https://instabox.sh/docs/reference/typescript/sandbox) | máquina virtual, 4 vCPU e 8 GiB | 1 máquina grátis, 100 GiB de saída por mês; Pro US$ 20/mês com US$ 20 de crédito, US$ 0,004 por vCPU-hora e US$ 0,00225 por GiB-hora | chave com escopos e presa a um workspace; modelo com Android; porta só é pública se publicada |
| E2B | microVM Firecracker | US$ 0,0504 por vCPU-hora; Pro US$ 150/mês | tem versão para instalar em servidor próprio com KVM |

Os dois primeiros externos entram no catálogo como **ferramenta de um Run**, e não como lugar onde o Run
roda. Entre eles, prefira o instabox: a chave limitada reduz o estrago de um vazamento, e o Android cobre
o que a emulação do navegador não cobre.

**O Docker continua padrão.** Uma microVM tem kernel próprio, mas o código do projeto sairia da
máquina e a worktree precisaria voltar antes de `release()`, ou o
[ADR 0002](0002-persistencia-antes-do-descarte.md) seria violado. O ganho de curto prazo está em
filtrar a rede do contêiner com `FACTORY_SANDBOX_NETWORK`.

Reavalie se um projeto executar código de estranhos ou se faltar máquina para os Runs em paralelo.

## Consequências

- Um serviço novo é um arquivo no catálogo. Uma ação que ninguém declarou não existe.
- Mudanças na API do serviço são problema nosso. A conferência contra as especificações oficiais está
  na [evidência](../operations/2026-12-23-catalogo-de-integracoes.md).
- Não há OAuth. Todos estes serviços aceitam token ou chave.
- O Webhook Tester não tem senha própria. O guia pede um proxy que proteja `/api` e deixe aberto o
  endereço que recebe.
- Celulares físicos ficam para depois. O navegador do Run emula o tamanho da tela, e o instabox tem Android.
- Apagar usa o id da máquina. A chave alcança também as que a IntraCode não criou, então use uma conta ou um
  workspace só para ela.
- Um comando na máquina externa dura até 40 s; o mais longo roda em segundo plano.
