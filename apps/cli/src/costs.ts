import type {
  CostReport,
  PriceEntry,
  PriceEntryInput,
} from "@software-factory/core";

type Flags = Map<string, string | boolean>;

/** A model price in USD per million tokens, or the monthly fee of a plan. */
export function priceFromFlags(flags: Flags): PriceEntryInput {
  const text = (name: string): string | undefined => {
    const value = flags.get(name);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  const need = (name: string): string => {
    const value = text(name);
    if (!value) throw new Error(`price set requires --${name}`);
    return value;
  };
  const usd = (name: string, value = need(name)): number => {
    if (!/^\d+(\.\d+)?$/.test(value))
      throw new Error(`--${name} must be a non-negative number`);
    return Number(value);
  };
  const common = {
    provider: need("provider"),
    source: need("source"),
    effectiveFrom: text("from") ?? new Date().toISOString().slice(0, 10),
  };
  if (text("monthly"))
    return { ...common, kind: "plan", monthlyUsd: usd("monthly") };
  const input = usd("input");
  return {
    ...common,
    kind: "rate",
    model: need("model"),
    rates: {
      input,
      output: usd("output"),
      cachedInput: text("cached-input") ? usd("cached-input") : input,
      cacheWrite: text("cache-write") ? usd("cache-write") : input,
    },
  };
}

/**
 * Reads the output of `opencode models --verbose`: a `provider/model` line and
 * the JSON of that model. Models listed at zero are free or part of a plan, so
 * they carry no API price.
 */
export function parseOpenCodeModels(
  output: string,
  options: { provider?: string; effectiveFrom: string },
): PriceEntryInput[] {
  return [...output.matchAll(/^\{\n[\s\S]*?\n\}$/gm)].flatMap(([block]) => {
    const { id, providerID, cost } = JSON.parse(block) as {
      id: string;
      providerID: string;
      cost?: {
        input: number;
        output: number;
        cache?: { read?: number; write?: number };
      };
    };
    if (options.provider && options.provider !== providerID) return [];
    if (!cost || (cost.input === 0 && cost.output === 0)) return [];
    return [
      {
        kind: "rate" as const,
        provider: providerID,
        model: id,
        source: "opencode models --verbose",
        effectiveFrom: options.effectiveFrom,
        rates: {
          input: cost.input,
          output: cost.output,
          // Zero here means that the list has no price for the cache.
          cachedInput: cost.cache?.read || cost.input,
          cacheWrite: cost.cache?.write || cost.input,
        },
      },
    ];
  });
}

/** True when the newest price of the same thing already says the same. */
export function isInForce(
  newestFirst: readonly PriceEntry[],
  entry: PriceEntryInput,
): boolean {
  if (entry.kind === "plan") {
    const plan = newestFirst.find(
      (price) => price.kind === "plan" && price.provider === entry.provider,
    );
    return plan?.kind === "plan" && plan.monthlyUsd === entry.monthlyUsd;
  }
  const rate = newestFirst.find(
    (price) =>
      price.kind === "rate" &&
      price.provider === entry.provider &&
      price.model === entry.model,
  );
  return (
    rate?.kind === "rate" &&
    (["input", "output", "cachedInput", "cacheWrite"] as const).every(
      (name) => rate.rates[name] === entry.rates[name],
    )
  );
}

const usd = (value: number | null): string =>
  value === null ? "—" : `US$ ${value.toFixed(4)}`;

export const formatPrice = (price: PriceEntry): string =>
  `${price.effectiveFrom.slice(0, 10)} ${price.provider}${
    price.kind === "plan"
      ? ` assinatura US$ ${price.monthlyUsd}/mês`
      : `/${price.model} entrada ${price.rates.input} saída ${price.rates.output} cache lido ${price.rates.cachedInput} cache gravado ${price.rates.cacheWrite} (US$ por milhão)`
  } · ${price.source}`;

export function formatCosts(report: CostReport): string {
  const { summary } = report;
  return [
    `Custo por Entrega aceita: ${usd(summary.costPerAcceptedDeliveryUsd)} (${summary.acceptedDeliveries} entregas aceitas, ${summary.runs} Runs)`,
    `Despesa: ${usd(summary.expenseUsd)} = real ${usd(summary.actualUsd)} + estimada ${usd(summary.estimatedUsd)} + rateada ${usd(summary.allocatedUsd)}`,
    `Fora da despesa: equivalente em API ${usd(summary.equivalentApiUsd)}, marginal ${usd(summary.marginalUsd)}`,
    ...(summary.unknownAttempts > 0
      ? [
          `Atenção: ${summary.unknownAttempts} de ${summary.attempts} tentativas sem custo conhecido. A despesa é um mínimo.`,
        ]
      : []),
    `Tokens: entrada ${summary.tokens.input}, cache lido ${summary.tokens.cacheRead}, cache gravado ${summary.tokens.cacheWrite}, saída ${summary.tokens.output}, raciocínio ${summary.tokens.reasoning}`,
    ...report.groups.map(
      (group) =>
        `${group.key || "(nenhum)"}: ${usd(group.expenseUsd)}, ${group.acceptedDeliveries} aceitas, ${usd(group.costPerAcceptedDeliveryUsd)} por entrega`,
    ),
  ].join("\n");
}
