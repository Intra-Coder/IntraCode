# Isolar agentes em Sandbox

Use este guia em um Runner Linux com Docker para que o agente não veja as credenciais nem os outros projetos da máquina. Leia antes o que é um [Sandbox](../learn/capacity.md#sandbox); o desenho está no [ADR 0088](../adr/0088-sandbox-por-comando.md).

## 1. Construa a imagem

A imagem precisa ter `opencode` 2, Git, `sh`, `timeout` e o que os comandos de verificação do projeto usam. Parta de [`deploy/sandbox/Dockerfile`](https://github.com/Intra-Coder/IntraCode/blob/main/deploy/sandbox/Dockerfile) e acrescente as ferramentas no estágio `tools`:

```sh
docker build -t software-factory-sandbox --build-arg OPENCODE_VERSION=X.Y.Z deploy/sandbox
```

## 2. Inicie o Runner

```sh
FACTORY_SANDBOX=docker FACTORY_SANDBOX_IMAGE=software-factory-sandbox bun run runner:dev
```

O Runner recusa iniciar se a imagem não existir. A credencial do provedor vem de `~/.local/share/opencode/auth.json`; para uma chave em variável, liste o nome em [`FACTORY_SANDBOX_ENV`](../reference/environment.md#FACTORY_SANDBOX_ENV).

## 3. Exija o Sandbox no projeto

Na política do projeto, `allowedSandboxes` impede que um Runner sem isolamento receba os Runs:

```json
{ "allowedSandboxes": ["docker"] }
```

## 4. Ajuste os limites

`cpuCores`, `memoryMb` e `diskMb` dos requisitos do Run viram limites reais. Ao passar deles, o Run termina `failed` com `Sandbox memory limit reached` ou `Sandbox disk limit reached`. Aumente o requisito e repita o Run.

## 5. Compartilhe o cache de pacotes

Aponte [`FACTORY_SANDBOX_STORE`](../reference/environment.md#FACTORY_SANDBOX_STORE) para um diretório que você preenche. Cada Run lê esse cache e guarda as próprias mudanças à parte, então um Run não altera o pacote que outro vai executar. Atualize o diretório quando nenhum Run estiver ativo.

## Confira

```sh
docker ps --all --filter label=factory.owner=software-factory
```

Sem Run ativo, a lista fica vazia. O evento `sandbox.finished` do Run mostra imagem, limites, código de saída e se o contêiner foi destruído. Para provar isolamento, limites e recuperação nesta máquina:

```sh
bun run test:pilot sandbox
```
