# Skills do projeto, versionadas e lidas da base revisada

Uma skill é instrução que o agente segue. Carregada de qualquer lugar, ela muda o comportamento do Run
sem registro, e uma entrega poderia escrever a instrução que o próprio revisor lê.

## Decisão

**Formato e lugar.** A skill usa o formato nativo do OpenCode, em `.opencode/skills/<id>/SKILL.md` no
repositório do projeto. A IntraCode não tem catálogo próprio nem instala skills em máquinas.

**Escopo.** O projeto lista em `policy.skills` cada `id` e, se quiser, as Tasks que podem carregá-lo. O
perfil do agente nega tudo por padrão; o Runner acrescenta uma permissão `skill` por `id` liberado. Skill
global da máquina ou do repositório fora da lista não carrega.

**Base revisada.** O Runner lê a skill do commit base, não do código em trabalho. Se o commit avaliado
tem outro conteúdo, a skill fica fora daquele Run e aparece em `changedSkills`. Ela volta a valer
depois de integrada.

**Gate de qualidade.** `checkSkill` exige: `name` igual ao diretório, `description` que diga quando usar,
`metadata.version` em três números, até 5.000 tokens estimados, links existentes e nenhuma credencial
aparente. Links simbólicos são recusados. Uma skill liberada que falta ou não passa encerra o Run como
`blocked`, com o motivo. `sf skill check --base REF` aplica o mesmo gate no repositório e ainda exige
versão nova quando o conteúdo muda.

**Registro.** `harness.prepared` guarda `id`, versão e checksum de todos os arquivos da skill.
`GET /api/skills` soma os Runs, os sucessos e os aceites de cada versão.

## Consequências

- O registro diz que o Run podia carregar a skill, não que ela causou o resultado.
- Uma correção urgente de skill precisa ser integrada antes de valer.
- Skills globais administradas fora do projeto não entram em Runs. Quem quiser uma delas a copia para o
  repositório, onde passa por revisão.
