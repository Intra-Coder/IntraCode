# Prova de restauração de código e gate de autorização de escrita

O ticket #22 preservou trabalho não persistido em uma cópia de recuperação checksumada fora
do checkout principal e reconciliou a perda do host sem sucesso nem Limpeza falsos. Faltava
transformar essa referência em uma prova determinística de restauração de código e fazer a
autorização de Tasks de escrita consumi-la sem ampliar a autonomia do piloto 0.1.1. Este ADR
registra o contrato do ticket #23, sujeito aos ADRs 0002, 0003, 0005, 0007 e 0012.

## Prova de restauração de código

O domínio compartilhado (`@software-factory/core`) expõe `evaluateCodeRestoration`.
A entrada é composta por:

- commit base esperado (o registro persistido do Run);
- referência da cópia de recuperação (`baseCommit`, `checksum` agregado, arquivos com
  caminho/checksum/tamanho e `bundleChecksum` opcional dos commits locais preservados);
- observação da restauração: existência da cópia, commit base materializado, arquivos
  reproduzidos, checksum agregado e checksum do bundle quando houver.

O checksum agregado é canônico e compatível com a cópia de recuperação do Runner:
SHA-256 de `path\0checksum\n` por arquivo na ordem registrada da árvore, acrescido de
`bundle\0checksum\n` quando existe bundle de commits locais.

A prova só é `verified` quando todas as condições valem ao mesmo tempo:

- a referência e a observação existem e são bem formadas;
- o commit base reproduzido e o commit base da referência são iguais ao esperado;
- todos os arquivos registrados aparecem com o mesmo checksum e não há arquivo extra;
- o checksum agregado reproduzido e o registrado coincidem;
- o bundle registrado, se houver, tem o mesmo checksum.

Qualquer falha produz `status: "rejected"` e um ou mais motivos estáveis:
`missing` (restauração/referência ausente), `corrupt` (conteúdo ou checksum corrompido),
`divergent` (conjunto de arquivos ou checksum registrado divergente),
`incomplete` (arquivo ou bundle registrado ausente) e `base-mismatch` (base diferente).
Prova reidratada de estado persistido é reavaliada a partir da referência e da observação,
nunca apenas das flags armazenadas. `summarizeCodeRestorationProof` produz uma projeção
segura para eventos, sem caminhos, conteúdos ou segredos.

## Restauração no Runner

O Runner reconstrói código a partir da cópia de recuperação com `restoreCodeFromRecovery`.
O destino precisa ficar fora do checkout principal do projeto e da worktree do Run. O Runner
cria um checkout Git destacado no commit base registrado, sobrepõe os arquivos da cópia
(excluindo `.git` e metadados da própria cópia), confere os checksums e devolve a prova do
domínio. Uma restauração rejeitada remove o destino parcial; a cópia de recuperação nunca é
alterada. A verificação é registrada no evento `restoration.verified`, com a projeção segura
(status, motivos, base esperada, base observada, checksums e contagem de arquivos) e chave de
idempotência determinística, sem conteúdo de arquivo, prompt ou segredo. O evento é emitido
enquanto o Run está ativo (`assigned`/`running`) e atribuído ao Runner; depois da transição
terminal, eventos tardios do Runner são recusados com `409` para não divergir o contexto
finalizado, e a prova permanece apenas em `result.restoration`.

## Gate de autorização de escrita

`evaluateTaskAuthorization` separa quatro verificações independentes:

- `policy`: política/autonomia do projeto (nível mínimo da Task e teto 4);
- `branch`: o piloto local só permite `dev`;
- `changeNature`: distingue Task de leitura de Task de escrita; no piloto 0.1.1 a escrita é
  recusada incondicionalmente por falta de publicador isolado;
- `restoration`: Tasks de leitura não exigem prova; Tasks de escrita exigem prova
  `verified`. Restauração ausente, divergente, corrompida, incompleta ou de base diferente
  bloqueia a verificação.

`authorized` só é verdadeiro quando as quatro verificações passam. Mesmo com restauração
verificada, `changeNature` mantém a recusa do piloto 0.1.1; a restauração é pré-requisito,
não escalada de autonomia. `authorize(task, policy, base, restoration?)` preserva o contrato
de string existente delegando ao gate.

O Orchestrator consome a prova reidratada em `result.restoration` (quando presente) ao
decidir claim e permit. Quando a recusa ocorre para uma Task de escrita, registra o evento
`write.refused` com a Task, a natureza, a versão do piloto, os motivos e as quatro
verificações separadas (incluindo apenas o resumo seguro da prova). Prompt, conteúdo de
artefato e segredos não entram no evento. O tipo `restoration.verified` é permitido no
endpoint de eventos do Runner; `write.refused` só é emitido pelo Orchestrator.

## Verificação

`bun run check` cobre o domínio (restauração válida, ausente, corrompida, divergente,
incompleta e de base diferente; verificações separadas; recusa de escrita do piloto mesmo
com prova válida), o Runner (cópia de recuperação real em worktree Git temporária, restauração
válida/corrompida/incompleta/divergente/de base diferente/ausente, isolamento fora do
checkout principal e eventos sem segredos) e o Orchestrator (evento `write.refused` e prova
reidratada). `bun run test:pilot` exercita restauração válida, corrompida, incompleta e de
base diferente contra o gate de escrita com Orchestrator, Runner, Git e PostgreSQL reais,
além da recusa de escrita do piloto e dos eventos persistidos sem segredos. A gravação dos
eventos `restoration.verified` é exercitada em um Run ativo atribuído ao Runner, enquanto um
evento tardio no Run já terminal é recusado sem alterar o contexto finalizado.

## Atualização — ticket #29

O ticket #29 substitui a recusa incondicional de escrita do piloto 0.1.1: no piloto 0.2,
Implement e Rework são autorizados quando autonomia, branch `dev`, natureza da alteração,
prova de restauração verificada e reservas de recurso compartilhado do Run permitem. O gate
ganha a verificação separada `resources` e registra `write.refused` com as cinco
verificações quando qualquer uma falha. O contrato de entrega de código, o commit na
worktree e a persistência das evidências estão em
[ADR 0025](0025-autorizacao-escrita-e-contrato-entrega-codigo.md).
