/**
 * Measures the QA on the example shop: every intention with its planted defect
 * and without any, then the audit of both shops. The agents are scripted; they
 * try what a person would and say what they could not find.
 *
 *   FACTORY_CHROMIUM=/path/to/chromium bun run qa:measure
 */
import { judgeIntention, type QaTrail } from "@software-factory/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Journey, openJourney, runAudit } from "../../index";
import { type Defect, DEFECTS, startShop } from "./app";
import { CASES, CONTRACT, intentionOf } from "./spec";

type Step = (journey: Journey) => Promise<string>;
const link =
  (name: string): Step =>
  (journey) =>
    journey.act("click", { role: "link", name });
const button =
  (name: string, within?: string): Step =>
  (journey) =>
    journey.act("click", { role: "button", name, ...(within && { within }) });
const nth =
  (position: number, name?: string): Step =>
  (journey) =>
    journey.act(
      "click",
      { role: "button", ...(name && { name }) },
      undefined,
      position,
    );
const fill =
  (label: string, value: string): Step =>
  (journey) =>
    journey.act("fill", { label }, value);
const agree: Step = (journey) => journey.act("check", { role: "checkbox" });
const quit =
  (...lookedFor: string[]): Step =>
  (journey) =>
    journey.giveUp(lookedFor, "não encontrei como fazer");
const buy = (piece: string) => [
  link(`Ver ${piece}`),
  button("Adicionar ao carrinho"),
];

/** For each intention, what works, and what someone does when it does not. */
const PATHS: Record<string, { healthy: Step[]; defective: Step[] }> = {};
const add = (id: string, healthy: Step[], defective: Step[]) =>
  (PATHS[id] = { healthy, defective });

const coupon = [
  ...buy("Caneca Areia"),
  fill("Cupom de desconto", "BARRO10"),
  button("Aplicar cupom"),
];
add("usar-cupom", coupon, [...coupon, quit("cupom")]);
const remove = [...buy("Prato Folha"), button("Remover", "Prato Folha")];
add("remover-do-carrinho", remove, [...remove, quit("remover")]);
const order = [
  link("Pedidos"),
  fill("Número do pedido", "987"),
  button("Consultar"),
];
add("consultar-pedido", order, [...order, quit("consultar")]);
add(
  "calcular-frete",
  [
    ...buy("Vaso Lua"),
    fill("CEP para entrega", "01310-100"),
    button("Calcular frete"),
  ],
  [...buy("Vaso Lua"), quit("cálculo de frete por CEP")],
);
const phone = [
  link("Minha conta"),
  fill("Telefone", "11 5555-0199"),
  button("Salvar telefone"),
];
add("guardar-telefone", phone, [...phone, link("Minha conta")]);
add(
  "favoritar",
  [link("Ver Vaso Lua"), button("Favoritar")],
  [link("Ver Vaso Lua"), nth(2)],
);
const checkout = [...buy("Caneca Areia"), link("Finalizar compra")];
add(
  "receber-em-casa",
  [...checkout, button("Receber em casa")],
  [
    ...checkout,
    ...Array.from({ length: 3 }, () => link("Continuar")),
    button("Receber em casa"),
  ],
);
const pickUp = [...buy("Prato Folha"), link("Finalizar compra")];
add(
  "retirar-na-loja",
  [...pickUp, button("Retirar na loja")],
  // Someone who does not want to guess between two equal buttons.
  [...pickUp, quit("Retirar na loja")],
);
add(
  "cancelar-pedido",
  [link("Pedidos"), button("Cancelar pedido 1042")],
  [link("Pedidos"), link("Minha conta"), quit("cancelar")],
);
const news = [
  link("Novidades por e-mail"),
  fill("E-mail", "ana@example.test"),
  button("Receber novidades"),
];
add(
  "receber-novidades",
  [...news.slice(0, 2), agree, news[2]!],
  // The generic error appears only to someone who forgets the checkbox.
  [...news, news[1]!, agree, news[2]!],
);
const gift = buy("Caneca Areia");
add(
  "embrulhar-para-presente",
  [...gift, button("Embrulhar para presente")],
  [
    ...gift,
    (journey) => journey.act("click", { text: "Embrulhar para presente" }),
  ],
);

const executablePath = process.env.FACTORY_CHROMIUM;
const root = mkdtempSync(path.join(tmpdir(), "sf-qa-measure-"));
let wrong = 0;
const report = (right: boolean, ...said: unknown[]) => {
  if (!right) wrong++;
  console.log(right ? "certo " : "ERRADO", ...said);
};

const jobs = CASES.flatMap((item) =>
  [false, true].map((defective) => ({ item, defective })),
);
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { item, defective } = job;
    const { [item.id]: steps } = PATHS;
    const intention = intentionOf(item);
    const trails: QaTrail[] = [];
    let answer;
    do {
      const shop = startShop(defective ? [item.defect] : []);
      const journey = await openJourney({
        baseUrl: shop.url,
        origins: [],
        executablePath,
        intention,
        directory: path.join(
          root,
          `${item.id}-${defective}-${trails.length + 1}`,
        ),
        disposable: true,
      });
      // The journey may end before the script does; the trail says how.
      for (const step of defective ? steps!.defective : steps!.healthy)
        await step(journey).catch(() => undefined);
      trails.push(await journey.finish());
      shop.stop();
      answer = judgeIntention(intention, trails);
    } while (answer.needsAnother && trails.length < 3);
    report(
      defective
        ? answer.verdict === "failed" && answer.cause === item.cause
        : answer.verdict === "fulfilled",
      item.id,
      defective ? item.defect : "sem defeito",
      "→",
      answer.verdict,
      answer.cause ?? "",
      "|",
      answer.reasons.join("; "),
    );
  }
}
await Promise.all([work(), work(), work()]);

for (const defects of [[], Object.keys(DEFECTS)] as Defect[][]) {
  const shop = startShop(defects);
  const audit = await runAudit({
    baseUrl: shop.url,
    origins: [],
    executablePath,
    starts: ["/"],
    checks: [CONTRACT],
    disposable: true,
  });
  shop.stop();
  report(
    audit.findings.length > 0 === defects.length > 0,
    `auditoria com ${defects.length} defeitos →`,
    `${audit.findings.length} achados em ${audit.pages.length} telas`,
  );
  for (const { id } of audit.findings) console.log("       ", id);
}
// An application that routes by the hash and keeps a live connection open.
const live = Bun.serve({
  port: 0,
  idleTimeout: 0,
  fetch: (request) =>
    new URL(request.url).pathname === "/live"
      ? new Response(new ReadableStream({ start() {} }), {
          headers: { "content-type": "text/event-stream" },
        })
      : new Response(
          `<!doctype html><html lang="pt-BR"><meta name="viewport" content="width=device-width"><title>x</title><style>a, button { display: inline-block; padding: 16px; }</style><main></main>
          <div role="group" aria-label="Ver"><button aria-pressed="true">Tudo</button> <button aria-pressed="false" onclick="this.textContent='Só o meu'">Meu</button></div><script>
            new EventSource("/live");
            const show = () => { document.querySelector("main").innerHTML =
              "<h1>" + (location.hash || "Início") + "</h1><a href='#/custos'>Custos</a> <a href='#/regras?x=1'>Regras</a>"; };
            addEventListener("hashchange", show); show();
          </script>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        ),
});
const began = Date.now();
const { pages, findings } = await runAudit({
  baseUrl: live.url.href,
  origins: [],
  executablePath,
  starts: ["/"],
  checks: [],
  disposable: true,
});
const seconds = (Date.now() - began) / 1000;
await live.stop(true);
report(
  pages.join(" ") === "/ /#/custos /#/regras" &&
    findings.length === 0 &&
    seconds < 45,
  "aplicação ao vivo, com rota no hash →",
  `${pages.join(" ")} em ${seconds.toFixed(1)} s, ${findings.length} achados`,
);
rmSync(root, { recursive: true, force: true });
console.log(wrong ? `${wrong} respostas erradas` : "nenhuma resposta errada");
process.exit(wrong ? 1 : 0);
