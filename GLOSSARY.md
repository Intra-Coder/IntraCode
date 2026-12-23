# IntraCode

A IntraCode coordena trabalho de engenharia em projetos independentes, com capacidade, recuperação e aceite verificáveis.

## Language

**Task**: Tipo de trabalho repetível, como implementar ou revisar uma mudança.
_Avoid_: job, workflow, ação

**Trigger**: Evento que inicia um **Run**.

**Run**: Uma execução de uma **Task** em um **Runner**, do **Trigger** ao encerramento.
_Avoid_: sessão

**Runner**: Máquina cuja capacidade é usada por um **Run** em um ambiente descartável.
_Avoid_: servidor, sandbox

**Spec**: Plano que uma pessoa e o arquiteto constroem em conversa: objetivo, decisões, critérios, perguntas abertas e **Recortes**. Só uma versão aprovada por uma pessoa vira trabalho.
_Avoid_: PRD, documento de requisitos

**Recorte**: Fatia vertical de uma mudança maior, pequena o bastante para um único **Run**, com critérios de prontidão próprios.
_Avoid_: subtarefa, passo

**Dependência**: Relação em que um **Recorte**, uma Issue ou um **Run** só começa depois que outro termina.
_Avoid_: job dependency, needs

**Caminho crítico**: A maior cadeia de **Dependências** ainda aberta de um projeto.

**Operador**: Pessoa identificada por um token ou pelo login da Tailnet, em nome de quem uma operação é registrada.
_Avoid_: usuário, admin

**Orchestrator**: Componente que recebe **Triggers**, seleciona **Runners** e acompanha os **Runs** até o encerramento.

**Sandbox**: Lugar onde um **Runner** executa o que não é confiável, isto é, o **Harness** e os comandos de verificação de um projeto. Pode ser o próprio host ou um contêiner descartável por comando. Autoridade, credenciais, Git e entrega ficam sempre fora dele.
_Avoid_: ambiente, container como nome do conceito, worktree isolada

**Navegador do Run**: Chromium que um projeto libera ao agente de um **Run**, limitado às origens da política. Abre a aplicação da worktree, grava as capturas do contrato e salva descobertas como testes.
_Avoid_: browser agent, automação de navegador

**Cofre**: Segredos de um projeto, por ambiente, que podem ser usados mas nunca lidos de volta. Cada um tem um destino fixo: uma **Integração** ou origens do **Navegador do Run**.
_Avoid_: gerenciador de senhas, secrets store

**Broker**: Processo que tem a única chave capaz de abrir o **Cofre**. Usa o segredo no lugar do agente e devolve a resposta sem ele. Não decide quem pode usar.
_Avoid_: proxy, injetor

**Concessão de segredo**: Permissão de uma pessoa para que uma **Task**, ou um único **Run**, faça ações nomeadas com um segredo até um prazo.
_Avoid_: grant, permissão de acesso

**Variável do projeto**: Valor que os processos de um projeto recebem em um **Run**: a aplicação, a auditoria e a verificação. É legível ou fica no **Cofre**. O **Harness** só conhece o nome.
_Avoid_: segredo do Runner, env do agente

**Conta de teste**: Credencial do **Cofre** para a aplicação da worktree, com uma nota pública sobre quem ela é. O seed do projeto pode criá-la e o agente pode entrar com ela sem ver a senha.
_Avoid_: usuário de produção, conta do agente

**Configuração da IntraCode**: Valor do arquivo de ambiente de um serviço instalado. Uma pessoa altera as permitidas pelo painel ou pela CLI, e a mudança vale no próximo início.
_Avoid_: política do projeto, variável do projeto

**Integração**: Serviço externo que o catálogo descreve: para que serve, qual segredo usa e quais ações são de leitura, escrita ou destrutivas. A que gera custo, expõe algo ou destrói dados fora de teste pede uma **Concessão de segredo** para o **Run**.
_Avoid_: plugin, conector

**Harness**: Ambiente de execução do agente que oferece acesso a um ou mais provedores e modelos.

**Perfil de agente**: Instruções e permissões versionadas de um papel, entregues ao **Harness** para uma **Task**.
_Avoid_: persona, prompt de sistema

**Release**: Um commit da IntraCode instalado à parte do checkout, com o qual o **Orchestrator** ou o **Runner** funciona até uma pessoa trocá-lo.
_Avoid_: deploy, versão de produção

**Repetição**: A mesma causa de falha, bloqueio ou recusa em pelo menos três **Runs** da mesma **Task** no período de uma Retro.
_Avoid_: tendência, padrão, falha frequente

**Skill**: Roteiro versionado do projeto, no formato nativo do **Harness**, que o agente carrega sob demanda. Só vale quando o projeto a libera para a **Task** e o conteúdo é o do commit base.
_Avoid_: plugin, prompt compartilhado, skill global

**Orçamento de contexto**: Limite de tokens estimados que uma tentativa envia ao **Harness**.

**Checkpoint**: Fatos persistidos de um **Run** encerrado com os quais o sucessor continua em um contexto novo.
_Avoid_: histórico da conversa

**Classificador**: Componente que caracteriza o trabalho de um ticket e as necessidades de cada **Task** para orientar a seleção de recursos.

**Modelo de decisão**: Modelo que responde a perguntas delimitadas sobre uma situação para subsidiar o **Orchestrator**.
_Avoid_: oráculo, decisor automático

**Definição de Modelo de decisão**: Pergunta fechada com alternativas discretas, limiares, identificador, versão e hash imutáveis após uso; qualquer mudança cria nova versão.
_Avoid_: prompt editável, definição sem versão

**Recomendação**: Saída estruturada de um **Modelo de decisão** com alternativa, confiança e justificativa curta, sempre advisory e nunca autorizadora de efeito por si só.
_Avoid_: decisão autorizada, comando de modelo

**Modo de observação**: Avaliação de um **Modelo de decisão** em que recomendações são comparadas com resultados reais sem influenciar o trabalho.

**Avaliação histórica**: Execução de uma **Definição de Modelo de decisão** sobre um **Conjunto de casos históricos** versionado, persistida de forma imutável com identidade de definição, conjunto e modelo, recomendação ou falha por caso, desfecho real, concordância, custo, latência e falhas, sempre advisory e sem alterar Runs.
_Avoid_: benchmark solto, avaliação sem versão

**Conjunto de casos históricos**: Conjunto versionado e imutável de casos sanitizados extraídos de Runs terminais reais, com fatos permitidos de Ticket/Run/projeto, desfecho real e checksum canônico de entrada.
_Avoid_: dataset sem versão, casos com prompt completo

**Avaliação registrada**: **Avaliação histórica** persistida em `decision_evaluations` à qual uma **Ativação de Modelo de decisão** deve referenciar, com definição, versão, hash e modelo coincidentes; sem ela a ativação é recusada e auditada.
_Avoid_: avaliação informal, ativação sem evidência

**Ativação de Modelo de decisão**: Decisão humana explícita, auditada e vinculada a uma avaliação registrada e à versão específica do **Modelo de decisão**/**Definição de Modelo de decisão**, que permite à **Recomendação** influenciar a seleção somente dentro da política do projeto; nunca autoriza efeito por si só.
_Avoid_: ativação automática, modelo ativo por padrão

**Fallback**: Alternativa elegível para executar uma **Task** quando a combinação preferencial falha ou fica indisponível; a causa classificada limita a troca às dimensões permitidas e, sem alternativa elegível, o **Run** termina bloqueado sem novo processo.

**Taxonomia de Fallback**: Catálogo público, fechado e versionado das nove causas determinísticas de **Fallback** (`quota-exhausted`, `model-unavailable`, `temporary-limit`, `api-failure`, `runner-saturation`, `harness-failure`, `insufficient-context`, `inadequate-result`, `invalid-authorization`), com as dimensões que cada causa pode trocar (`model`, `provider`, `effort`, `runner`, `harness`) e as restrições que nenhum **Fallback** pode contornar (`policy`, `quality`, `permissions`, `privacy`, `budget`); autorização inválida encerra sem **Fallback**.
_Avoid_: motivo genérico, erro do agente

**Missão**: Conjunto de **Runs** que contribuem para o mesmo resultado sob limites comuns de escopo e orçamento.

**Orçamento**: Limite em USD compartilhado no **Orchestrator** para um **Run**, projeto ou **Missão**, verificado e debitado por reserva atômica antes de cada tentativa; esgotado, bloqueia o **Run** sem iniciar novo processo.
_Avoid_: crédito local do Runner, saldo em memória

**Cota**: Limite de unidades de tentativa por provedor, conta, modelo e janela, compartilhado no **Orchestrator** entre **Runners** e máquinas com reinício determinístico de janela, verificado e debitado na mesma reserva transacional do **Orçamento** antes de cada tentativa; esgotada, bloqueia o **Run** com impedimento ou encaminha a alternativa autorizada sem repetir o provedor.
_Avoid_: cota local do Runner, crédito por máquina

**Orçamento e capacidade de manutenção**: Limites dedicados por projeto às **Tasks** `retro` e `ratchet`, com orçamento em escopo `maintenance` e máximo de Runs de manutenção ativos, separados do orçamento e da concorrência da operação principal; esgotados ou não configurados, bloqueiam o início do **Run** com motivo registrado sem criar Oferta, Reserva de capacidade, runtime, worktree ou processo.
_Avoid_: limite global implícito, consumir orçamento principal

**Task Ratchet**: Execução `ratchet` disparada por relógio ou política dentro dos limites dedicados de manutenção, que escolhe um **Item de dívida delimitado** e produz um PR pequeno pelo contrato normal de entrega, com escopo e evidência auditados.
_Avoid_: refatoração ampla automática, PR fora do contrato de entrega

**Item de dívida delimitado**: Registro versionado por projeto com chave, título, descrição, área, caminhos permitidos, evidência e limites de arquivos/linhas para a **Task Ratchet**; a seleção grava escopo e evidência e o PR resultante não pode exceder esses limites.
_Avoid_: backlog ilimitado, dívida sem escopo ou evidência

**Registro de uso por tentativa**: Relato estruturado e sanitizado do **Harness** com provedor, modelo, esforço, tokens, custo reportado, duração e resultado de uma tentativa, persistido pelo **Orchestrator** associado à tentativa, ao **Run**, ao projeto e à **Missão**; apenas campos permitidos atravessam a fronteira.
_Avoid_: telemetria livre, relatório com prompt

**Agregação de uso**: Soma determinística e versionada de registros de uso por **Run**, projeto e **Missão**, incluindo tentativas em **Fallback** no custo do **Run**, ordenada por identificadores estáveis.
_Avoid_: total ad hoc, custo só da última tentativa

**Custo por Entrega aceita**: Métrica determinística e versionada que divide o custo real registrado das tentativas e Runs no escopo (incluindo tentativas em **Fallback** e Runs sem entrega aceita) pelo número de entregas aceitas, agregada por **Run**, projeto e **Missão** e nula quando não há entrega aceita.
_Avoid_: custo por Run iniciado, custo estimado, média sem denominador

**Modelo de custo** (_Cost Model_): Regra que dá a cada tentativa uma única origem de valor (real, estimado, rateado ou sem custo conhecido) a partir do relato do **Harness** e do catálogo de preços. O equivalente em API e o custo marginal são informativos e nunca somam na despesa.
_Avoid_: custo total sem origem, zero como custo desconhecido

**Experimento de CI**: Comparação entre duas medições da mesma pipeline, antes e depois de uma única mudança, com veredito determinístico. Uma mudança que corta checks ou testes é recusada mesmo que fique mais rápida, e gera um **Run** que a desfaz.
_Avoid_: benchmark, tuning, otimização sem medida

**Oferta**: Proposta de atribuição de um **Run** a um **Runner** elegível, com lease de validade limitada, que só se torna execução após confirmação explícita do **Runner**; sem confirmação, expira e libera a **Reserva de capacidade** sem criar runtime, worktree ou processo.

**Reserva de capacidade**: Parcela da capacidade de um **Runner** comprometida com um **Run**, inclusive antes do consumo efetivo. Fica pendente durante a **Oferta**, só é considerada efetiva após a confirmação, tem TTL da política renovado apenas por progresso confirmado e, ao expirar, é reconciliada encerrando o **Run** proprietário e liberando a capacidade.

**Reserva de recurso compartilhado**: Exclusividade temporária de admissão de um **Run** sobre uma chave opaca de recurso compartilhado, com TTL renovado apenas por progresso confirmado e reconciliada quando expira, sem conceder propriedade nem autorização de **Limpeza** sobre o recurso subjacente.

**Estágio de capacidade**: Classificação determinística de um **Runner** (`normal`, `attention`, `pressure`, `critical`, `emergency` ou `recovery`) calculada pelo **Orchestrator** a partir de métricas, política, margens e saúde de dependências, que ajusta a concorrência efetiva e margens, bloqueia novas **Tasks** em `emergency` e exige verificação para voltar de `recovery` a `normal`.

**Fencing token**: Época monotônica por **Run** gravada em **Ofertas**, leases, Reservas de capacidade e reservas de recursos compartilhados; toda escrita aceita pelo **Orchestrator** exige o token vigente do detentor atual, e tokens antigos são rejeitados com evento auditável.
_Avoid_: lock id, lease token

**Reatribuição**: Transferência de um **Run** com detentor perdido para outro **Runner** elegível quando a política do projeto permite, usando o **Contexto do Run** persistido e as provas reconciliadas, com nova época de **Fencing token** e bloqueio para recuperação se houver trabalho não persistido.
_Avoid_: retry automático, reexecução do Runner antigo

**Revisão independente**: Avaliação de uma versão por um responsável que não participou da produção nem da correção dessa versão.

**Revisão automatizada**: Task executada em Run novo com contexto novo derivado do pacote de contexto e das evidências persistidas, sem reutilizar sessão do Harness nem permissão de escrita sobre o código revisado, que produz aprovação ou achados estruturados vinculados ao commit, base, diferencial, verificações determinísticas e evidências.
_Avoid_: revisão na sessão de produção, autoaprovação

**Revisão visual**: Revisão automatizada de interface executada em Run novo, independente e somente leitura que lê as capturas originais persistidas e a versão aprovada da referência do cenário/dispositivo, registra a referência/versão usada e emite achados estruturados com referência/versão, dispositivo, cenário, desvio, severidade e evidência; aprovação exige cenários obrigatórios cobertos, verificações determinísticas de formato/dimensões/checksum/vínculo aprovadas e ausência de desvio bloqueante; fica obsoleta com motivo e evento ao mudar a base/commit do projeto ou a versão aprovada da referência, bloqueando o aceite até nova execução ou Rework.
_Avoid_: revisão na sessão de produção, aprovação sem referência, captura inválida aceita, revisão obsoleta autorizando aceite

**Rework**: Task de escrita executada em Run novo com os achados delimitados e o commit/base exatos de uma Revisão automatizada que produziu `findings` ou com o feedback humano de `request-rework`, em worktree isolada, que produz novo commit e evidências e dispara nova Revisão automatizada em Run novo com identidade de revisor independente; quando o Run revisado tem contrato de captura de interface, o Rework herda o contrato, produz novas capturas originais vinculadas ao novo commit/base e dispara nova Revisão visual independente, deixando capturas/revisões anteriores auditáveis e obsoletas.
_Avoid_: corrigir na sessão de revisão, rework sem achados delimitados, rework visual sem novas capturas

**Limite de tentativas de Rework**: Política configurável `maxReworkAttempts` (padrão 2) que limita quantos Rework podem ser agendados no ciclo; ao esgotar, o ciclo termina `blocked` para decisão humana sem esperar dentro do Run.
_Avoid_: loop infinito de revisão, espera humana dentro do Run

**Linhagem de Rework**: Relação auditável achado→Rework→novo commit→nova Revisão vinculada por `run_reworks`, revisões e publicação no branch/PR da linhagem.
_Avoid_: achado sem correção rastreável, commit sem revisão seguinte

**Identidade de revisão**: Conjunto de Run de origem, Runner, papel (`producer`, `corrector`, `reviewer`) e identidade do agente/harness; aprovação é rejeitada quando o revisor coincide com qualquer identidade que produziu ou corrigiu o commit avaliado.
_Avoid_: agente sem identidade, sessão compartilhada

**Contrato de revisão**: Artefato estruturado `review` com vínculo a `sourceRunId`, `baseRef`, `baseCommit`, `evaluatedCommit`, diferencial e `diffChecksum`, verificações determinísticas do Runner com resultado e checksum, evidências obrigatórias checksumadas, identidade do revisor, veredito e achados com severidade, arquivo/localização, descrição e evidência; vínculo ausente, commit divergente, verificação ausente/reprovada ou evidência faltante invalida a revisão.
_Avoid_: aprovação textual, achado solto sem evidência

**Modelo de aceite**: Classificação distinta em cinco estados — Run encerrado, Entrega persistida, Entrega integrada, Entrega aceita e Entrega publicada — em que Entrega aceita exige verificações determinísticas e Revisão independente aprovadas sobre o commit atual e Entrega publicada exige operação `authorize-publication` autorizada em nível 4 com registro persistido para o commit esperado.

**Entrega incompleta**: Trabalho preservado que ainda não reúne todos os artefatos exigidos para uma **Entrega persistida**.

**Entrega persistida**: Resultado cujos artefatos obrigatórios podem ser recuperados sem o **Runner** original.

**Entrega integrada**: Resultado incorporado à branch de destino por operação `authorize-integration` autorizada em nível 3+, com evidência de Revisão independente aprovada e Integration validation atuais para Runs de escrita, confirmação humana, auditoria sanitizada e registro persistido em `run_integrations`.
_Avoid_: integração em nível 2, promoção automática para main

**Entrega aceita**: Resultado que satisfaz os critérios de aceite aplicáveis, com evidências verificadas.

**Entrega publicada**: Resultado disponibilizado no ambiente autorizado por operação `authorize-publication` nível 4 confirmada, com prova persistida em `run_environment_publications`, distinta do aceite e da integração.
_Avoid_: publicação automática, publicação como aceite

**Limpeza**: Remoção ou encerramento de recursos que a IntraCode criou e pode provar que estão sem consumidores.

**Expiração**: Condição de um recurso cuja idade supera o TTL do seu tipo; apenas o torna elegível para avaliação de **Limpeza**, nunca autoriza descarte sozinho.

**Orçamento de cache**: Limite de bytes aproximados de caches regeneráveis por **Runner** ou projeto; o excedente aparece como pendência até poder ser limpo com as mesmas provas.

**Recuperação**: Reconstrução do estado operacional a partir do Orchestrator, Git e artefatos persistidos após falha.

**Prova de restauração de código**: Resultado verificado de que uma restauração reproduz o commit base e o conteúdo/checksum registrados da cópia de recuperação; restauração ausente, divergente, corrompida, incompleta ou de base diferente não gera prova e bloqueia a autorização de escrita.
_Avoid_: restauração presumida, checksum sem conteúdo

**Prova de base limpa**: Evidência emitida pelo **Orchestrator** de que um **Run** de escrita sem trabalho anterior na linhagem começa exatamente no commit e na árvore da base do projeto, vinculada ao detentor e ao fencing token.
_Avoid_: worktree limpa presumida, dispensa de prova

**Contrato de entrega de código**: Registro versionado que vincula commit SHA, base SHA, diferencial sanitizado, verificações determinísticas executadas pelo Runner e evidências com checksums SHA-256 à versão exata, fechado por um checksum de vínculo canônico; declarações textuais do Harness não comprovam verificação.
_Avoid_: relatório de testes do agente, diff sem checksum, evidência solta

**Contrato de evidência visual**: Artefato versionado de captura original com dispositivo/viewport, cenário, passos, resultado esperado/observado, formato, dimensões reais, checagem de segredos, checksum SHA-256 dos bytes e vínculo exato a base/commit; validado deterministicamente pelo Orchestrator, persistido fora da worktree com bytes separados dos metadados e recuperável sem o Runner original.
_Avoid_: captura declarada pelo agente, miniatura como original, imagem sem vínculo de versão

**Contrato de captura**: Declaração versionada (`visual-capture-contract`) vinculada a um Run de interface com cenários obrigatórios, cada um com dispositivo/viewport, passos e resultado esperado; chega ao Harness no Run, o Runner coleta originais e metadados da área autorizada e o Orchestrator recusa captura ausente, divergente ou que não cubra os cenários contratados.
_Avoid_: contrato implícito no prompt, captura parcial aceita, declaração textual do Harness

**Miniatura derivada**: Artefato de navegação gerado sob demanda a partir de uma evidência visual original, exposto em endpoint derivado com dimensões e checksum próprios e vínculo `derivedFrom` ao checksum original; declarado explicitamente como derivado (`role: "derived"`, `original: false`), persistido separado do original e nunca elegível como captura original em validação, revisão ou aceite.
_Avoid_: miniatura como original, miniatura substituindo evidência, original reduzido

**Referência aprovada**: Artefato versionado de protótipo ou design system por projeto, cenário e dispositivo/viewport, com origem declarada, formato, dimensões reais, checksum SHA-256 e bytes originais validados deterministicamente, imutável a cada nova versão e recuperável sem o Runner original.
_Avoid_: referência mutável, versão sobrescrita, miniatura como referência

**Publicação de código**: Vínculo persistido de um Run com branch próprio, commit verificado no remoto e PR em rascunho contendo resumo, diferencial, verificações e evidências vinculados ao commit exato, reconciliável de forma idempotente sem duplicar PR nem branch órfão.
_Avoid_: push direto em main, promoção automática de dev para main, branch compartilhada

**Contexto por Run** (`run-context`, **Contexto do Run**): Pacote versionado montado pelo **Orchestrator** a partir do estado persistido, com fatos delimitados para uma **Retomada** sem conversa nem raciocínio privado do Harness.
_Avoid_: prompt completo, sessão, transcrição

**Snapshot de execução**: **Contexto do Run** empacotado na transição para `running`, antes do Harness, que registra qual contexto orientou a execução; seu checksum fica em `context.packaged`.
_Avoid_: contexto inicial mutável, cache da execução

**Contexto finalizado**: **Contexto do Run** reconstruído deterministicamente na transição terminal e finalizado uma única vez com evento `context.finalized`, preservando o checksum do **Snapshot de execução** em `previousChecksum`.
_Avoid_: contexto terminal recriado, segundo snapshot

**Cópia local do contexto**: Cópia verificada do **Snapshot de execução** gravada pelo **Runner** em `runs/<runId>/context.json`, fora da worktree, e conferida contra o manifesto de ownership e o **Orchestrator**.
_Avoid_: cópia na worktree, fonte independente de verdade

**Linhagem** (`linhagemKind`, `lineage_kind`/`lineageKind`): Relação persistida entre um **Run** e o **Run anterior** (`previousRunId`), usada por **Retry**, **Resposta humana** e **Rework**; a linhagem completa de revisão/rework também liga achado, correção, commit e nova revisão.
_Avoid_: herança de sessão, fork de conversa

**Retry**: Novo **Run** com identidade própria, vinculado por **Linhagem** a um **Run** bloqueado, criado por `POST /api/runs/:id/requeue`.
_Avoid_: reabrir Run bloqueado, reiniciar sessão

**Resposta humana**: Novo **Run** com identidade própria, vinculado por **Linhagem** a um **Run** bloqueado, cujo prompt incorpora a resposta humana registrada.
_Avoid_: editar Run bloqueado, injetar mensagem em sessão existente

**Falha de ambiente**: Falha atribuída a evidências determinísticas do período do **Run** — pressão de recurso, perda de host ou heartbeat, rede ou **Runner** saturado —, distinta de cota, harness, autorização e falha funcional, que não incrementa regressão funcional e orienta retry/fallback por causa.
_Avoid_: flake, erro do agente

**Falha funcional**: Falha sem evidência determinística de ambiente, cota, harness, autorização ou política, contabilizada como regressão funcional em separado das falhas de ambiente.
_Avoid_: regressão presumida, falha genérica

**Falha de política**: Bloqueio determinístico por `implementation-paused`, `rework-limit-exhausted` ou limite de reatribuições, classificado na categoria `authorization` com causa `policy`, sem retry nem fallback automático e sem contar como regressão funcional.
_Avoid_: falha funcional por política, nova tentativa cega

**Run anterior**: Resumo verificável (`previousRun`) incluído no **Contexto do Run** de um sucessor, com identidade, tipo de **Linhagem**, desfecho, checksum do contexto e artefatos verificados, nunca o contexto completo recursivo.
_Avoid_: contexto recursivo, histórico de conversa

**Proposta Retro**: Proposta sanitizada e versionada produzida pela Task Retro a partir de uma amostra configurável de PRs integrados ou de um período definido, com problema, evidência, hipótese, métrica esperada, custo estimado, escopo sugerido, origem auditada e artefatos checksumados; fica pendente de decisão humana e nunca cria Trigger nem Run automaticamente.
_Avoid_: sugestão executável, proposta que autoriza efeito

**Decisão de proposta Retro**: Operação estruturada humana única (`decide-retro-proposal`) que aceita, rejeita ou arquiva uma **Proposta Retro** com motivo sanitizado; somente o aceite explícito materializa Trigger e Run vinculados à proposta, enquanto rejeição e arquivamento registram motivo, removem a proposta da fila de pendências e não criam trabalho; recomendação de modelo e conteúdo da proposta nunca autorizam efeito.
_Avoid_: aprovação automática de proposta, rejeição sem motivo, proposta decidida ainda pendente

**Prova**: Registro determinístico de entrega, verificação, revisão ou validação (`delivery`, `verification`, `review`, `validation`) vinculado a `baseRef`, `baseCommit` e `evaluatedCommit`; fica obsoleta quando a base do projeto avança ou diverge, com motivo e evento, e exige nova execução ou Rework. Entrega aceita exige provas atuais de `delivery`, `verification` e `review` independente aprovada sobre o commit atual.
_Avoid_: evidência solta sem base, prova implicitamente válida, aceite sem revisão

**Task Integration validation**: Task de leitura disparada por candidato aprovado ou avanço de `dev` que valida em worktree isolada a composição entre o commit aprovado e a base atual, registra evidência `integration-validation` vinculada a `baseRef`, `baseCommit` e `evaluatedCommit` e, em conflito ou divergência, invalida a validação anterior e exige nova validação ou Rework.
_Avoid_: merge direto no checkout principal, validação sem vínculo à base, conflito aceito silenciosamente

**Base do projeto**: Ref e commit observados pelo **Orchestrator** para a branch base configurada do projeto (por exemplo `refs/remotes/origin/dev`), usados para comparar e invalidar **Provas**.
_Avoid_: base presumida, branch local mutável

**Regime de fila**: Estado persistido por projeto (`open` ou `paused`) que resume a fila ativa de revisão/integração (`automated-review`, `rework`, `integration-validation`) contra o limiar `reviewQueueThreshold` e o modo explícito `implementationPauseMode`; em `paused`, novas Tasks de escrita equivalentes a Implement (`implement`, `ratchet`) são bloqueadas na admissão com motivo, enquanto revisão, Rework e validação de integração continuam elegíveis. A pausa e a retomada explícitas são operações estruturadas confirmadas que persistem o motivo sanitizado (`implementationPauseReason`), recalculam o regime e emitem evento transacional.
_Avoid_: fila em memória, pausa sem motivo

**Retenção**: Prazos por projeto para artefatos persistidos, cópias de recuperação, resultados de Runs antigos e áreas de recuperação; entregas aceitas, em revisão ou em integração ficam protegidas até o estado terminal aplicável e o prazo configurado, e a expiração só gera candidatos de **Limpeza** sujeitos às mesmas provas de propriedade, consumidores e persistência.
_Avoid_: expurgo automático por idade, descarte sem prova

**Política de retenção**: Configuração `policy.retention.ttlSeconds` (`artifact`, `recovery-copy`, `run-result`, `recovery-area`) validada no cadastro do projeto e exposta em API e CLI com os itens retidos, protegidos, expiráveis e limpos.
_Avoid_: TTL global único, prazo implícito

**Operação estruturada**: Contrato único de comando humano com ator, entrada, políticas aplicáveis, efeito pretendido, alternativas, recomendação (quando houver), escolha efetiva, resultado e limpeza, validado pela política e auditado sem segredos nem raciocínio privado; compartilhado por API, CLI, MCP e web.
_Avoid_: comando ad hoc por superfície, efeito sem auditoria

**Direcionamento**: Runner ou modelo que uma pessoa fixa para um **Run** na fila. Restringe a política do projeto e nunca a amplia.
_Avoid_: forçar runner, override de modelo

**Painel**: Aplicação web servida pelo **Orchestrator** que lê a API e envia **Operações estruturadas**, sem regra própria.
_Avoid_: dashboard, control plane

**Superfície MCP**: Adaptador stdio JSON-RPC 2.0 local que expõe o mesmo catálogo de **Operações estruturadas**, comandos em linguagem natural e leituras da central do Orchestrator sem regra ou efeito próprios, forçando `actor.surface = mcp` e restrito a loopback/confiança local do piloto; autenticação futura permanece registrada em ADR.
_Avoid_: caminho privilegiado, política duplicada no cliente MCP

**Comando em linguagem natural**: Entrada textual de operador interpretada deterministicamente como uma **Operação estruturada** proposta, com campos extraídos e sem executar efeitos diretamente; a proposta passa pela política e autonomia antes de qualquer efeito, exige confirmação humana estruturada quando irreversível ou de controle/integração/publicação e deixa auditoria sanitizada, com recomendação separada da escolha efetiva, compartilhada pela central, API e CLI.
_Avoid_: executar texto livre, interpretador como autoridade, comando divergente por superfície

**Autonomia**: Teto de autoridade de nível 0–4 configurado por projeto, branch e natureza da alteração (`read`, `write`, `integration`, `publication`, `control`); overrides de branch e natureza apenas restringem o teto do projeto, e recomendações de modelo nunca ampliam a autoridade.
_Avoid_: autorização por recomendação, nível sem contexto

**Decisão de política**: Resultado determinístico da avaliação de uma operação ou Task — `accepted`, `blocked` ou `requires-confirmation` — com checks e motivos separados, distinto da recomendação e da escolha efetiva.
_Avoid_: aprovação implícita, recomendação como autorização

**Central de decisões**: Leitura operacional persistida pelo **Orchestrator** que reúne **Runs** bloqueados com motivo, **Contexto do Run**, artefatos e evidências, decisões pendentes e aprovações derivadas das **Operações estruturadas**, segredos que vencem, **Intenções** sem confirmação, comandos do **Despachante** que esperam, **Escolhas** por revisar, revisões, filas por tipo/estado e os cinco estados de aceite, compartilhada por API, CLI e dashboard e sanitizada sem segredos nem raciocínio privado.
_Avoid_: conversa do Harness, painel em memória, decisão sem evidência

**Automanutenção**: Política do projeto consumidor que identifica mudanças na própria IntraCode independentemente da Task de origem e exige Revisão independente aprovada e aprovação humana explícita vinculada ao Run e ao commit antes de qualquer integração, com auditoria sanitizada de origem, decisão humana e resultado; proíbe novo Trigger de automanutenção derivado de Run que mudou a própria IntraCode ou de cadeia recursiva, com motivo registrado e sem criar Run nem runtime.
_Avoid_: autoaprovação, integração sem aprovação humana, revisão substituída por confirmação, trigger recursivo de automanutenção

**Origem e linhagem de Trigger/Run** (`origin`, `lineage`): Registro versionado e sanitizado da procedência de um Trigger ou Run (`manual`, `github`, `human-decision` ou `automation`), com ator, operação, decisão, Run/Trigger de origem, cadeia de nós trigger/run, profundidade e `selfMaintenanceRunIds`, usado para auditar decisões humanas e automação e recusar cadeias recursivas de automanutenção.
_Avoid_: trigger sem origem, automação sem cadeia, origem sem sanitização

**Intenção**: Objetivo de uma pessoa na língua do domínio, com ponto de partida, caminho esperado, **Orçamento de atrito** e resultado visível na tela, ligado aos critérios da **Spec** que prova. Sem confirmação humana, é hipótese.
_Avoid_: caso de teste, script de navegação

**Orçamento de atrito**: Caminho esperado mais os desvios tolerados, definidos antes da execução. Passar dele só reprova com causa na tela, repetida em execuções independentes.
_Avoid_: número de tentativas, tolerância do agente

**Avaliação de QA**: Julgamento de uma entrega, de um endereço ou da base, feito pelo núcleo a partir da auditoria sem agente e de execuções independentes de cada **Intenção**; termina cumprida, reprovada (*função ausente ou quebrada* ou *caminho falho*) ou inconclusiva.
_Avoid_: opinião do agente, teste passou

**Regressão de QA**: Caminho gravado de uma **Intenção** que falhou e passou a funcionar, repetido sem agente em toda Avaliação seguinte.
_Avoid_: teste intermitente, repetição até ficar verde

**Despachante**: Agente sem ferramentas que responde a uma pessoa sobre a IntraCode e propõe **Operações estruturadas** de uma lista fechada, a partir de um retrato sem texto de terceiros. A pessoa é o ator; o **Orchestrator** decide.
_Avoid_: agente que comanda workers, assistente com acesso às ferramentas

**Escolha**: Decisão que um agente tomou para não parar o **Run**, declarada com pergunta, opção, motivo, alternativas e se dá para desfazer. É alegação do agente, não bloqueia a integração e espera uma pessoa manter ou mudar.
_Avoid_: aprovação automática, decisão de política
