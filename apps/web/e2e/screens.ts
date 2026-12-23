import { sealSecret, type SecretKind } from "@software-factory/vault/seal";
import type { FactoryStore } from "@software-factory/store";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const CHECKOUT = `<!doctype html><html lang="pt-BR"><style>
body{margin:0;font:16px/1.5 system-ui;background:#fbf7f1;color:#2a2118}
header{padding:14px 18px;background:#7c3b1e;color:#fff;font-weight:700}
main{padding:18px}p{margin:0;display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid #e6d9c8}
button{width:100%;margin-top:18px;padding:13px;border:0;border-radius:8px;background:#7c3b1e;color:#fff;font:inherit;font-weight:700}
</style><header>Loja</header><main><h1>Seu pedido</h1>
<p><span>2 cafés</span><b>R$ 64,00</b></p><p><span>Frete, 3 dias</span><b>R$ 12,90</b></p>
<p><span>Total</span><b>R$ 76,90</b></p><button>Pagar</button></main></html>`;

/** Fills the screens that need a vault, an agent's report or a conversation. */
export async function seedScreens({
  store,
  sql,
  runs,
  specId,
  commit,
  call,
}: {
  store: FactoryStore;
  sql(text: string): void;
  runs: Record<"delivered" | "blocked" | "failed" | "queued", string>;
  specId: string;
  commit: string;
  /** The panel's own requests, with the operator's token. */
  call(path: string, body?: unknown): Promise<Record<string, unknown>>;
}) {
  const actor = { id: "ana", surface: "web" };
  const operate = (kind: string, input: Record<string, unknown>) =>
    call("/api/operations", {
      kind,
      projectId: "shop",
      surface: "web",
      actor,
      input,
      confirmation: { confirmed: true, by: actor.id },
    });

  // What the agents decided without waiting.
  await store.recordChoices({
    runId: runs.delivered,
    projectId: "shop",
    choices: [
      {
        question: "O total mostra o frete antes de a pessoa informar o CEP?",
        chosen: "Não. O frete só aparece depois do CEP.",
        why: "Um valor provisório mudaria no fim da compra e pareceria cobrança a mais.",
        alternatives: ["Mostrar uma faixa de valores", "Mostrar “a calcular”"],
        undoable: true,
      },
      {
        question: "Como arredondar centavos no desconto?",
        chosen: "Sempre para baixo, a favor de quem compra.",
        why: "É a regra que o resto do carrinho já usa.",
        alternatives: ["Arredondar para o mais próximo"],
        undoable: true,
      },
      {
        question: "O que fazer com pedidos antigos sem frete?",
        chosen: "Preenchi com zero na migração.",
        why: "A coluna nova não aceita valor vazio.",
        alternatives: ["Aceitar valor vazio"],
        undoable: false,
      },
    ],
  });
  const [kept] = await store.listChoices({ projectId: "shop" });
  await operate("review-choice", {
    choiceId: kept!.id,
    decision: "keep",
    reason: "Combina com o carrinho",
  });

  // Two answers of the dispatcher; no Runner takes part in this suite.
  const turn = (message: string, runId: string) =>
    store.createDispatcherTurn({
      projectId: "shop",
      message,
      actor: { id: "ana", surface: "web" },
      runId,
      snapshot: {} as never,
    });
  const talk = async (message: string) => {
    const { id } = await store.createRun({
      projectId: "shop",
      task: "dispatch",
      ticketRef: "Despachante",
      prompt: message,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    sql(
      `UPDATE runs SET status='succeeded', started_at=now(), finished_at=now() WHERE id='${id}'`,
    );
    return id;
  };
  const ask = async (message: string) => turn(message, await talk(message));
  await store.endDispatcherTurn(await ask("O que está parado e por quê?"), {
    reply:
      "Um trabalho espera você: falta decidir a moeda do preço.\n\nOutro parou sozinho, porque a verificação falhou. Ele pode ser refeito.",
    sources: [
      { label: "Vender para fora do Brasil", path: `runs/${runs.blocked}` },
      { label: "Decisões", path: "decisions" },
    ],
    commands: [],
  });
  await store.endDispatcherTurn(
    await ask("Refaça o que falhou e cancele o que está na fila."),
    {
      reply: "Pedi as duas coisas. O cancelamento precisa da sua autorização.",
      sources: [],
      commands: [
        {
          kind: "retry-blocked-run",
          label: "Tentar de novo",
          refused: "este trabalho não está bloqueado; ele falhou",
        },
        {
          kind: "cancel-run",
          label: "Cancelar trabalho",
          projectId: "shop",
          input: { runId: runs.queued, reason: "Pedido de ana" },
          detail: "Quanto tempo leva a entrega para o Norte?",
          waits: true,
          refused: null,
        },
      ],
    },
  );

  // Values go through the same door as the panel's: sealed before they leave.
  const { key } = (await call("/api/vault?projectId=shop")) as {
    key: { publicKey: string };
  };
  const keep = async (
    secret: {
      name: string;
      kind: SecretKind;
      integration?: string;
      origins: string[];
      environment?: string;
      note?: string;
      expiresAt?: string;
    },
    value: Record<string, string>,
  ) => {
    const { note, expiresAt, ...rest } = secret;
    const binding = {
      projectId: "shop",
      environment: "test",
      integration: null,
      ...rest,
    };
    return (await call("/api/vault/secrets", {
      actor,
      ...binding,
      sealed: await sealSecret(key.publicKey, binding, value),
      expiresAt: expiresAt ?? null,
      note: note ?? null,
    })) as { id: string };
  };
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString();
  const customer = await keep(
    {
      name: "cliente",
      kind: "credential",
      origins: ["worktree:"],
      note: "Compra uma vez por mês, com endereço em Manaus",
    },
    { username: "cliente@example.com", password: "uma-senha-de-teste" },
  );
  await operate("grant-secret", {
    secretId: customer.id,
    task: "qa",
    actions: "browser,process",
    reason: "QA da loja",
    days: 30,
  });
  await keep(
    {
      name: "admin",
      kind: "credential",
      origins: ["worktree:"],
      note: "Vê todos os pedidos",
    },
    { username: "admin@example.com", password: "outra-senha-de-teste" },
  );
  const mail = await keep(
    {
      name: "mailpit",
      kind: "credential",
      integration: "mailpit",
      origins: ["http://127.0.0.1:8025"],
      expiresAt: inDays(5),
    },
    { username: "qa", password: "senha-da-caixa" },
  );
  await operate("grant-secret", {
    secretId: mail.id,
    task: "qa",
    actions: "mailpit.search",
    reason: "Ler o código de confirmação",
    days: 7,
  });
  await keep(
    { name: "PAYMENT_KEY", kind: "variable", origins: ["worktree:"] },
    { value: "valor-de-teste" },
  );
  for (const [name, value] of [
    ["SHIPPING_DAYS", "30"],
    ["STORE_NAME", "Loja de teste"],
  ])
    await operate("set-variable", { name, value, reason: "Ambiente de teste" });

  // One assessment that failed, with what the browser saw.
  const browser = await chromium.launch({
    executablePath: process.env.FACTORY_CHROMIUM || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 520 } });
  await page.setContent(CHECKOUT);
  const picture = await page.screenshot();
  await browser.close();
  const video = readFileSync(join(import.meta.dir, "journey.webm"));
  const intention = (id: string, goal: string, position: number) => ({
    id,
    goal,
    criteria: [position],
    start: "/",
    path: ["abrir o carrinho", "informar o CEP", "ver o resumo"],
    maxDeviations: 2,
    result: [],
    phone: id === "ver-frete",
  });
  const assessmentId = await store.createQaAssessment({
    projectId: "shop",
    sourceRunId: runs.delivered,
    specId,
    retestOf: null,
    address: null,
    commitSha: commit,
    criteria: ["O resumo mostra frete e prazo", "Sem CEP, o pedido não fecha"],
    plan: {
      intentions: [
        intention("ver-frete", "saber quanto custa o frete antes de pagar", 1),
        intention("exigir-cep", "ser avisado de que falta o CEP", 2),
      ],
      checks: [],
    },
    hypothesis: false,
    createdBy: "ana",
  });
  const silent = {
    kind: "silent-action" as const,
    detail: "botão “Pagar” sem CEP",
  };
  for (const [index, [id, reached]] of (
    [
      ["ver-frete", true],
      ["ver-frete", true],
      ["exigir-cep", false],
      ["exigir-cep", false],
    ] as const
  ).entries()) {
    const run = await store.createRun({
      projectId: "shop",
      task: "qa",
      ticketRef: "acme/shop#12",
      prompt: "avaliar",
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    await store.addQaExecution({
      assessmentId: assessmentId!,
      runId: run.id,
      intentionId: id,
      audits: index === 0,
    });
    const step = (action: string, target: string, at: number) => ({
      action,
      target,
      address: "/carrinho",
      signals: [] as (typeof silent)[],
      picture: at === 3 ? "passo-3.png" : null,
      at: at * 1000,
    });
    const steps = [
      step("Clicou em", "Carrinho", 1),
      step("Preencheu", reached ? "CEP" : "Cupom", 2),
      step("Clicou em", reached ? "Calcular frete" : "Pagar", 3),
    ];
    if (!reached) steps[2]!.signals = [silent];
    const report = {
      audit:
        index === 0
          ? { findings: [], pages: ["/", "/carrinho", "/pagar"], passed: [] }
          : null,
      trail: {
        outcome: reached ? "reached" : "gave-up",
        steps,
        shortest: reached ? 3 : null,
        missed: reached
          ? null
          : {
              lookedFor: "um aviso de que falta o CEP",
              reason: "Nada mudou na tela depois de clicar em Pagar.",
              existsSomewhere: false,
              appearsOnReload: false,
            },
      },
      replay: null,
      proposal: null,
    };
    sql(
      `UPDATE qa_executions SET report='${JSON.stringify(report)}' WHERE run_id='${run.id}';
       UPDATE runs SET status='succeeded', assigned_runner='mini-1', started_at=now(), finished_at=now() WHERE id='${run.id}';
       INSERT INTO qa_files (run_id, name, content_type, content) VALUES
         ('${run.id}', 'passo-3.png', 'image/png', decode('${picture.toString("base64")}','base64')),
         ('${run.id}', 'jornada.webm', 'video/webm', decode('${video.toString("base64")}','base64'))`,
    );
  }
  // Reading it is what makes the Orchestrator judge the evidence.
  await call(`/api/qa/${assessmentId}`);
  const proposed = await store.createQaAssessment({
    projectId: "shop",
    sourceRunId: null,
    specId: null,
    retestOf: null,
    address: null,
    commitSha: commit,
    criteria: [],
    plan: {
      intentions: [intention("achar-produto", "achar um produto pelo nome", 1)],
      checks: [],
    },
    hypothesis: true,
    createdBy: "ana",
  });
  sql(
    `UPDATE qa_assessments SET status='finished', verdict='inconclusive', finished_at=now(),
       outcome='{"reasons":["ninguém confirmou as intenções"],"intentions":[]}' WHERE id='${proposed}'`,
  );
  return { assessmentId: assessmentId! };
}
