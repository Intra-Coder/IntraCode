# Modelo de custo: origem do valor, catálogo de preços e rateio

O [ADR 0045](0045-custo-por-entrega-aceita.md) soma o custo informado pelo Harness. Isso basta para
chave de API com preço conhecido, mas o OpenCode informa `0` quando o modelo não tem preço ou é pago
por assinatura. Somar esses zeros fazia o trabalho parecer gratuito.

## Decisão

Cada tentativa tem uma **origem do valor**, e as origens não se misturam:

| Origem | Quando | Conta como despesa |
| --- | --- | --- |
| Real | o Harness informou uma cobrança | sim |
| Estimado | sem cobrança informada: tokens × preço vigente | sim |
| Rateado | o provedor é pago por assinatura | sim |
| Sem custo conhecido | não há cobrança, preço nem assinatura | não; o total vira um mínimo |

Outros dois valores acompanham a tentativa e nunca entram na despesa:

- **Equivalente em API:** quanto os mesmos tokens custariam a preço de API.
- **Marginal:** quanto a tentativa somou à conta. É zero dentro de uma assinatura.

**Tokens.** O OpenCode entrega cinco contadores que não se sobrepõem: entrada sem cache, cache lido,
cache gravado, saída visível e raciocínio. Cada um é cobrado uma vez, e o raciocínio usa o preço de
saída.

**Catálogo.** `price_catalog` só recebe inclusões. Cada linha tem fonte e data de início, e uma
tentativa usa o preço vigente quando aconteceu. Um preço novo não muda o passado. Sem preço de cache,
vale o de entrada. A IntraCode não traz preços de fábrica: a pessoa cadastra com `price set` ou importa
a lista do Harness com `price import`.

**Rateio.** A mensalidade é dividida entre todas as tentativas do provedor no mês, pelo equivalente em
API ou, se alguma não tiver preço, pelos tokens. O mês em curso conta só a parte já decorrida.

**Relatório.** `GET /api/costs` calcula na leitura, a partir das tentativas e do catálogo. O período
escolhe os Runs pela criação e inclui todas as tentativas deles, para que dinheiro e Entregas aceitas
venham dos mesmos Runs.

## Consequências

- Com chave própria, o valor "real" é o que o Harness calculou, não a fatura do provedor.
- Preços por faixa de contexto não são modelados; a tentativa soma passos de tamanhos diferentes.
- Horas de máquina dos Runners não entram na despesa.
- Orçamentos e a métrica versionada do ADR 0045 continuam usando só o custo informado. A métrica v1
  declara `missingCost: zero`; o relatório novo mostra quantas tentativas isso esconde.
