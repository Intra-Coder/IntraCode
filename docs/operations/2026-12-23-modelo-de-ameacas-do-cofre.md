# Modelo de ameaças do cofre

Acompanha o [ADR 0094](../adr/0094-cofre-e-broker.md) e o [ADR 0099](../adr/0099-variaveis-do-projeto-e-configuracoes.md).

## O que protegemos

Credenciais de integrações, contas de teste, cookies de sessão, sementes TOTP e certificados A1 com a
senha. O pior caso é o certificado: quem o copia assina em nome do titular.

## Quem pode atacar

| Agente da ameaça | O que já controla |
| --- | --- |
| Texto de página, e-mail, Issue ou PR | o que o agente lê |
| Agente enganado | os pedidos do Run dele |
| Código alterado pelo agente | processos da worktree, com o usuário do Runner no modo `native` |
| Quem obtém uma cópia do banco | tudo o que o Orchestrator persiste |
| Orchestrator ou painel comprometido | banco, API e conversa com o Broker |
| Runner comprometido | os Runs atribuídos a ele |
| root na máquina do Broker | tudo |

## Ameaças e controles

| # | Ameaça | Controle | Prova |
| --- | --- | --- | --- |
| 1 | Cópia do banco revela segredos | só existe valor selado; a chave privada fica no Broker | teste lê todas as tabelas à procura do valor |
| 2 | O painel ou a API devolve o valor | não há rota de leitura; o Orchestrator não tem a chave | teste de rotas |
| 3 | O texto manda usar um segredo em outro endereço | o agente não informa endereço; a origem é autenticada e redirecionamentos não são seguidos | teste com origem trocada e com redirecionamento |
| 4 | O texto manda executar uma ação destrutiva | só ações nomeadas na Concessão; produção é leitura | teste no Orchestrator e no Broker |
| 5 | Uma Issue pública cria um Run que usa segredos | Run com texto do GitHub só usa Concessão que o nomeia | teste de origem |
| 6 | O agente concede a si mesmo | conceder exige operador autenticado e recusa a superfície `mcp`; um Runner não alcança a rota | teste de acesso |
| 7 | Uso depois da revogação | toda autorização consulta o banco; nada fica em cache | teste revoga entre dois usos |
| 8 | Uso por Run encerrado ou Runner antigo | Run ativo e fencing em cada pedido | teste de fencing |
| 9 | O serviço ecoa o segredo na resposta | o Broker oculta o valor e as formas base64, URL, JSON, hexadecimal e HTML | teste com serviço que ecoa |
| 10 | A página ecoa a senha na tela | texto e endereço ocultos; elementos com o valor cobertos na captura | teste com página que ecoa |
| 11 | O segredo aparece em `ps`, log ou histórico | a CLI só lê de arquivo ou da entrada padrão; erros não citam valores | teste da CLI |
| 12 | Troca de um segredo por outro no banco | dados autenticados diferentes; não abre | teste de troca |
| 13 | Uso sem registro | a auditoria é gravada antes de chamar o Broker | teste com o Broker desligado |
| 14 | O agente publica um DNS ou gera custo com uma Concessão ampla | custo, exposição e perda fora de teste exigem Concessão para aquele Run | teste no Orchestrator |
| 15 | A resposta do serviço traz outro segredo | cada leitura copia só campos nomeados | teste com `client_secret`, variáveis de ambiente e cookies |
| 16 | Chave de produção cadastrada como teste | o Broker só aceita o formato de teste no cadastro e no uso | teste no Broker |
| 17 | O Harness ou o prompt recebe uma variável secreta | só os processos do projeto a recebem; o agente vê nomes | piloto lê o ambiente dos outros processos da máquina |
| 18 | Uma variável muda como um programa roda (`LD_PRELOAD`, `NODE_OPTIONS`, `GIT_*`) | nomes reservados recusados no cadastro | teste de nomes |
| 19 | A verificação ou a aplicação imprime a variável | da verificação só fica o checksum da saída; em páginas, erros e relatório, o valor, as formas codificadas e a senha dentro de um endereço são ocultados | piloto com verificação e página que imprimem |
| 20 | O agente grava o valor no código entregue | a entrega é recusada antes do push | teste da conferência com um diff |
| 21 | O painel afrouxa o acesso, redireciona uma credencial ou troca o que a máquina executa | lista fechada do que pode mudar, com motivo | teste de cada grupo recusado |
| 22 | Um valor cria outra linha no arquivo de ambiente | uma linha, sem aspas simples nem cifrão; o texto é relido antes de gravar | teste com quebra de linha |
| 23 | Um agente ou Runner altera a IntraCode | só pessoa autenticada em `web` ou `cli` | teste de acesso |

## Riscos aceitos

- **root na máquina do Broker lê tudo.** TPM ou HSM reduziriam a cópia da chave, não o uso.
- **Orchestrator comprometido usa segredos dentro da origem cadastrada** e pode pedir para si os do
  navegador. Não consegue copiar os de integração. Por isso o navegador deve receber só contas de teste.
- **No modo `native`, o código da worktree roda com o usuário do Runner** e pode agir como ele nos Runs
  atribuídos. Fica limitado às Concessões ativas. Use o Sandbox Docker onde houver segredo relevante.
- **Um navegador que serve a worktree entrega a senha ao código alterado pelo agente.** Por isso esse
  navegador só recebe segredos do ambiente `test`.
- **O agente consegue ler as variáveis e contas que os processos do projeto recebem.** Ele escreve o código
  desses processos e, no modo `native`, também lê `/proc` deles. No Docker, divide o contêiner. O piloto
  confirma que a leitura é possível. A ocultação não cobre um valor transformado pelo código, e a rede do
  Run pode levá-lo para fora. Por isso só existe o ambiente `test`; use valores descartáveis.
- **Quem opera o painel pode trocar tokens da IntraCode** no arquivo de ambiente, mas não os lê de volta.
- **Chave pública falsa.** Um Orchestrator comprometido poderia trocar a chave no cadastro. A CLI mostra
  a impressão digital, que deve bater com a mostrada pelo Broker ao iniciar.
- **JavaScript não garante apagar a memória.** O valor vive no Broker até a coleta de lixo.
- **Segredo curto** (menos de 6 caracteres) não é aceito, porque ocultá-lo estragaria qualquer texto.
  Códigos TOTP são ocultados mesmo assim e expiram em 30 segundos.
