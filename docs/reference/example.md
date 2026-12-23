# Pacote de exemplo

Export público de `@software-factory/example`, usado como exemplo mínimo de biblioteca do workspace.

## <a id="greet"></a>greet

```ts signature
export declare function greet(name: string): string;
```

Retorna a saudação `Hello, <name>!` com `name` sem espaços nas bordas. Lança `Error` com a mensagem `name is required` quando o nome informado fica vazio após remover os espaços.

**Learn:** [IntraCode](../learn/overview.md#factory)
