/**
 * Drives the built panel in Chromium against a real Orchestrator.
 *
 *   bun run test:web                    run the journeys
 *   bun run test:web --shots DIRECTORY  also save a screenshot of each page
 *   bun run test:web --only TEXT        run the journeys whose name has TEXT
 *   bun run test:web --serve            only start the seeded IntraCode
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import axe from "axe-core";
import { chromium, type Page } from "playwright-core";
import { startFactory } from "./factory";

const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : undefined;
const factory = await startFactory();

if (process.argv.includes("--serve")) {
  console.log(`${factory.url}\ntoken: ${factory.token}`);
  await new Promise((resolve) => process.once("SIGINT", resolve));
  await factory.stop();
  process.exit(0);
}

const browser = await chromium.launch({
  executablePath: process.env.FACTORY_CHROMIUM || undefined,
});
const problems: string[] = [];

async function open(viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: shots ? 2 : 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => problems.push(`page error: ${error}`));
  page.on("console", (message) => {
    // The browser logs each refused request; the journeys check those.
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource")
    )
      problems.push(`console: ${message.text()}`);
  });
  return page;
}

async function signIn(page: Page) {
  await page.goto(factory.url);
  await page.getByLabel("Token de operador").fill(factory.token);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.getByRole("heading", { name: "Resumo", level: 1 }).waitFor();
}

/** Opens a page as somebody who chose a theme and already entered. */
async function enter(
  path: string,
  {
    theme = "light",
    ...viewport
  }: { theme?: string; width?: number; height?: number } = {},
) {
  const page = await open({ width: 1440, height: 900, ...viewport });
  await page.addInitScript(
    ([token, chosen]) => {
      sessionStorage.setItem("software-factory.token", token!);
      localStorage.setItem("factory.theme", chosen!);
    },
    [factory.token, theme],
  );
  await go(page, path);
  return page;
}

async function go(page: Page, path: string) {
  await page.goto(`${factory.url}/#/${path}`);
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  await page.waitForFunction(
    () => !document.body.innerText.includes("Carregando…"),
  );
}

async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const runState = async (id: string) => (await factory.store.getRun(id))?.status;
const lastOperation = async () =>
  (await factory.store.listOperations({ projectId: "shop", limit: 1 }))[0];

/** Everything the panel can read about the vault, as one text. */
async function vaultAnswers() {
  const answers = await Promise.all(
    ["/api/vault", "/api/vault/uses", "/api/operations?limit=100"].map(
      async (path) =>
        (
          await fetch(`${factory.url}${path}`, {
            headers: { authorization: `Bearer ${factory.token}` },
          })
        ).text(),
    ),
  );
  return answers.join("\n");
}

const everyScreen = () => [
  "overview",
  "decisions",
  "work",
  "work?view=board",
  "work?view=triggers",
  "map",
  "ci",
  "qa",
  `qa/${factory.assessmentId}`,
  "ask",
  "planning",
  `planning/${factory.specId}`,
  `runs/${factory.runs.delivered}`,
  `runs/${factory.runs.blocked}`,
  "costs",
  "fleet",
  "projects",
  "rules",
  "variables",
  "accounts",
  "vault",
  "integrations",
  "settings",
  "settings/GitHub",
  "appearance",
  "dispatcher",
  "more",
];

const journeys: Record<string, () => Promise<void>> = {
  async "a wrong token is refused and the right one opens the summary"() {
    const page = await open();
    await page.goto(factory.url);
    await page.getByLabel("Token de operador").fill("sft_wrong");
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByLabel("Token de operador").waitFor();
    await signIn(page);
    // The first screen says in sentences what goes on and what waits.
    await page.getByText("Um trabalho segue sem você.").first().waitFor();
    await page.getByText("esperam uma resposta sua.").waitFor();
    await shot(page, "resumo");
  },

  async "a CI experiment shows its verdict and opens from the panel"() {
    const page = await enter("ci");
    await page.getByText("Antes rodavam 100 testes; depois, só 80.").waitFor();
    await page
      .getByRole("link", { name: "Ver o trabalho que desfaz" })
      .waitFor();
    await shot(page, "esteira");
    await page.getByRole("button", { name: "Novo experimento" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Projeto").selectOption("shop");
    await dialog.getByLabel("Esteira").fill("ci.yml");
    await dialog.getByLabel("O que medir").selectOption("runnerSeconds");
    await dialog.getByLabel("Hipótese").fill("Guardar o cache do Bun");
    await dialog.getByRole("button", { name: "Medir e começar" }).click();
    // The seeded project has no GitHub: the reason reaches the operator.
    await dialog.getByText("não tem um repositório do GitHub").waitFor();
  },

  async "work is listed, filtered, boarded and mapped"() {
    const page = await enter("work");
    await page.getByRole("link", { name: "Quanto tempo leva" }).waitFor();
    await shot(page, "trabalhos");
    await page.getByLabel("Estado").selectOption("failed");
    await page.getByText("Por que o carrinho esvazia").waitFor();
    assert.equal(await page.getByText("Quanto tempo leva").count(), 0);
    await go(page, "work?view=board");
    await page
      .getByRole("region", { name: /Espera você/ })
      .getByText("Vender para fora do Brasil")
      .waitFor();
    await shot(page, "quadro");
    await go(page, "work?view=triggers");
    await page.getByRole("listitem").first().waitFor();
    await go(page, "map");
    await page.getByText("Pronto para começar").first().waitFor();
    await shot(page, "mapa");
    await go(page, "fleet");
    await page.getByRole("meter", { name: "Memória" }).first().waitFor();
    await page.getByText("ninguém definiu", { exact: false }).first().waitFor();
    await page.getByText("port:5173").waitFor();
    await shot(page, "maquinas");
  },

  async "a request goes to a chosen machine and model, moves, then is cancelled"() {
    const page = await enter("ask");
    await page.getByLabel("O pedido").fill("Mapeie o checkout");
    await page
      .getByRole("combobox", { name: "Projeto", exact: true })
      .selectOption("shop");
    await page.getByText("Investigar", { exact: true }).click();
    await page.getByRole("button", { name: /Escolher máquina/ }).click();
    await page.getByLabel("Máquina").selectOption("mini-1");
    await page.getByLabel("Modelo").selectOption("openai/gpt-strong#high");
    await page.getByLabel("Referência").fill("acme/shop#99");
    await shot(page, "pedir");
    await page.getByRole("button", { name: "Pedir", exact: true }).click();
    await page.getByRole("link", { name: "Abrir o trabalho" }).click();
    await page.getByRole("heading", { name: "Mapeie o checkout" }).waitFor();
    await page.getByText("à espera de mini-1").waitFor();
    const id = decodeURIComponent(page.url().split("/runs/")[1]!);
    assert.deepEqual((await factory.store.getRun(id))?.dispatch, {
      runnerId: "mini-1",
      model: "openai/gpt-strong#high",
    });

    const dialog = page.getByRole("dialog");
    await page.getByRole("button", { name: "Mudar máquina" }).click();
    await dialog.getByLabel("Motivo").fill("mini-1 vai desligar");
    await dialog.getByLabel("Máquina").selectOption("nuc-2");
    await dialog.getByRole("button", { name: "Mudar" }).click();
    await page.getByText("à espera de nuc-2").waitFor();

    await page.getByRole("button", { name: "Cancelar", exact: true }).click();
    // The sheet says what it does, and closing it changes nothing.
    await dialog.getByText("A máquina para o agente").waitFor();
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
    assert.equal(await runState(id), "queued", "sent without an answer");
    await page.getByRole("button", { name: "Cancelar", exact: true }).click();
    await dialog.getByLabel("Motivo").fill("pedido errado");
    await dialog.getByRole("button", { name: "Cancelar trabalho" }).click();
    await page.getByText("Foi cancelado.").first().waitFor();
    assert.equal(await runState(id), "cancelled");
    assert.deepEqual((await lastOperation())?.actor, {
      id: "ana",
      surface: "web",
    });
  },

  async "events arrive while the page of a work is open"() {
    const page = await enter(`runs/${factory.runs.queued}`);
    const log = page.getByRole("log", { name: "Registro" });
    await log.getByText("O pedido chegou à IntraCode.").waitFor();
    await factory.store.addEvent(factory.runs.queued, "e2e.live", { step: 1 });
    const live = log.getByText("e2e.live", { exact: true });
    await live.waitFor();
    assert.equal(await live.count(), 1);
  },

  async "a delivery shows what changed and sends a comment to correction"() {
    const page = await enter(`runs/${factory.runs.delivered}`);
    await page.getByRole("link", { name: "PR #7" }).waitFor();
    // The path says where it stopped and why, in words.
    await page.getByText(/O que impede: .*falta uma prova/).waitFor();
    await page.getByText("Só o agente diz").first().waitFor();
    await page.getByText("+export const total = 2;").waitFor();
    await page.getByText("O total saiu da tela").waitFor();
    await page.getByText("Encontrou diferenças").waitFor();
    await shot(page, "trabalho");
    await page
      .getByRole("listitem")
      .filter({ hasText: factory.comment })
      .getByRole("button", { name: "Pedir correção" })
      .click();
    const dialog = page.getByRole("dialog");
    assert.equal(
      await dialog.getByLabel("O que precisa mudar").inputValue(),
      factory.comment,
    );
    assert.equal(await dialog.getByLabel("Arquivo").inputValue(), "total.ts");
    await dialog.getByRole("button", { name: "Enviar" }).click();
    // This delivery was never reviewed, so the Orchestrator refuses it.
    await dialog
      .getByRole("alert")
      .getByText("ainda não tem uma revisão concluída")
      .waitFor();
    await shot(page, "recusa");
  },

  async "a person authorizes what the Dispatcher asked for"() {
    const page = await enter("decisions");
    const asked = page
      .getByRole("listitem")
      .filter({ hasText: "ana pediu ao Despachante" });
    await asked.getByText(/Cancelar trabalho: /).waitFor();
    await shot(page, "decisoes");
    assert.equal(await runState(factory.runs.queued), "queued");
    await page.getByRole("button", { name: "Despachante" }).click();
    const chat = page.getByRole("complementary", { name: "Despachante" });
    await chat.getByText("A IntraCode recusou").waitFor();
    await shot(page, "despachante");
    await chat.getByRole("button", { name: /^Autorizar/ }).click();
    await chat.getByText("Feito").waitFor();
    await asked.waitFor({ state: "detached" });
    // Out of the list, the answer still says what came of it.
    await page
      .getByRole("status")
      .getByText(/^Feito\. Cancelar/)
      .waitFor();
    assert.equal(await runState(factory.runs.queued), "cancelled");
  },

  async "a message to the Dispatcher starts a turn that reads IntraCode"() {
    const page = await enter("overview");
    await page.getByRole("button", { name: "Despachante" }).click();
    const chat = page.getByRole("complementary", { name: "Despachante" });
    await chat.getByLabel("Projeto que recebe os pedidos").selectOption("site");
    const field = chat.getByLabel("Mensagem ao Despachante");
    await field.fill("Quanto gastei nos últimos 30 dias?");
    await field.press("Enter");
    await chat.getByText("Lendo a IntraCode…").waitFor();
    assert.equal(await field.inputValue(), "");
    const [run] = (await factory.store.listRuns({ limit: 5 })).filter(
      ({ task }) => task === "dispatch",
    );
    assert.equal(run?.projectId, "site");
  },

  async "answering a doubt starts a new work"() {
    const page = await enter("decisions");
    await page.getByRole("button", { name: "Responder" }).click();
    const dialog = page.getByRole("dialog");
    // The question is in front of who answers it.
    await dialog.getByText("Em que moeda o preço aparece").waitFor();
    await dialog.getByLabel("Sua resposta").fill("Use BRL");
    await dialog.getByRole("button", { name: "Enviar resposta" }).click();
    await page.getByRole("link", { name: "Abrir o trabalho" }).click();
    await page
      .getByRole("heading", { name: "Vender para fora do Brasil" })
      .waitFor();
    assert.equal(await runState(factory.runs.blocked), "blocked");
  },

  async "a person keeps one choice of an agent and changes another"() {
    const page = await enter("decisions");
    const card = (question: string) =>
      page.getByRole("listitem").filter({ hasText: question });
    await card("Como arredondar centavos")
      .getByRole("button", { name: "Manter" })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Manter" }).click();
    await card("Como arredondar centavos").waitFor({ state: "detached" });

    await card("O total mostra o frete")
      .getByRole("link", { name: "Mudar…" })
      .click();
    await dialog.getByText("Outra resposta").click();
    await dialog.getByLabel("Sua resposta").fill("Mostre a partir de R$ 0");
    await shot(page, "escolha");
    await dialog.getByRole("button", { name: "Mudar" }).click();
    // The delivery was never reviewed, so its correction has nothing to start
    // from. What matters: the reason arrives and the choice stays open.
    await Promise.race([
      dialog.getByRole("alert").waitFor(),
      page.getByText("Mudada por você").waitFor(),
    ]);
    const kept = (await factory.store.listChoices({ projectId: "shop" })).find(
      ({ question }) => question.startsWith("Como arredondar"),
    );
    assert.equal(kept?.state, "kept");
  },

  async "a service key is registered, granted and replaced, never read back"() {
    const page = await enter("integrations");
    const dialog = page.getByRole("dialog");
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") sent.push(request.postData() ?? "");
    });
    // The vault accepts only a test key of this service outside production.
    const values = ["primeira", "segunda"].map((name) =>
      ["rk", "test", `prova${name}4f1c9a`].join("_"),
    );
    await page
      .getByRole("button", { name: "Cadastrar chave de Stripe" })
      .click();
    await dialog.getByLabel("Projeto").selectOption("shop");
    await dialog.getByLabel("Token").fill(values[0]!);
    await shot(page, "chave");
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await dialog.waitFor({ state: "detached" });
    const stripe = page.getByRole("region", { name: "Stripe" });
    await stripe.getByRole("button", { name: /Chave de teste/ }).click();
    await stripe.getByText("versão 1").waitFor();

    await stripe.getByRole("button", { name: "Permitir o uso" }).click();
    await dialog.getByRole("switch").first().check();
    await dialog.getByRole("button", { name: "Permitir" }).click();
    await dialog.waitFor({ state: "detached" });
    await stripe.getByRole("button", { name: "Retirar" }).first().waitFor();

    await stripe.getByRole("button", { name: "Substituir o valor" }).click();
    await dialog.getByLabel("Token").fill(values[1]!);
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await stripe.getByText("versão 2").waitFor();
    await shot(page, "integracoes");
    const seen = `${sent.join("\n")}\n${await vaultAnswers()}\n${await page.content()}`;
    for (const value of values)
      assert.ok(!seen.includes(value), "a value left the device in the clear");
    assert.ok(sent.some((body) => body.includes("sealed")));
  },

  async "a test account is registered for the project to create"() {
    const page = await enter("accounts");
    const dialog = page.getByRole("dialog");
    await page.getByRole("button", { name: "Nova conta" }).click();
    await dialog
      .getByRole("combobox", { name: "Projeto" })
      .selectOption("shop");
    await dialog.getByLabel("Papel").fill("gerente");
    await dialog.getByLabel("Usuário").fill("gerente@example.com");
    await dialog.getByLabel("Senha").fill("prova_conta_51d0aa");
    await dialog.getByLabel(/Quem é esta pessoa/).fill("Aprova devoluções");
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("button", { name: /gerente.*SEED_GERENTE/ }).waitFor();
    await shot(page, "contas");
    assert.ok(!(await vaultAnswers()).includes("prova_conta_51d0aa"));
  },

  async "a missing variable of the project is filled in"() {
    const page = await enter("variables");
    const missing = page.getByRole("region", { name: "Faltam" });
    await missing.getByRole("button", { name: /Preencher/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("textbox", { name: "Valor" })
      .fill("loja@example.com");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await missing.waitFor({ state: "detached" });
    await page
      .getByRole("region", { name: "Definidas" })
      .getByText("loja@example.com")
      .waitFor();
    await shot(page, "variaveis");
  },

  async "a setting of IntraCode is changed and waits for a restart"() {
    const page = await enter("settings");
    await page.getByRole("link", { name: "GitHub" }).click();
    await page.getByRole("button", { name: /FACTORY_GITHUB_POLL_MS/ }).click();
    await page
      .getByRole("button", { name: /FACTORY_GITHUB_POLL_MS/ })
      .last()
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Valor").fill("60000");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await page.getByText("Um ajuste espera").waitFor();
    await page.getByText("60000 · espera reiniciar").waitFor();
    // What decides where a credential goes is not for the panel.
    await page.getByRole("button", { name: /FACTORY_GITHUB_API_URL/ }).click();
    await page.getByText("Só muda no servidor:").waitFor();
    await shot(page, "ajustes");
  },

  async "new constructions pause at once and can be resumed"() {
    const page = await enter("overview");
    const dialog = page.getByRole("dialog");
    const shop = page
      .getByRole("region", { name: "Novas construções" })
      .getByRole("listitem")
      .filter({ hasText: "Loja" });
    for (const [action, after] of [
      ["Pausar", "Retomar"],
      ["Retomar", "Pausar"],
    ] as const) {
      await shop.getByRole("button", { name: action }).click();
      await dialog.getByLabel("Motivo").fill("janela de manutenção");
      await dialog.getByRole("button", { name: action }).click();
      await shop.getByRole("button", { name: after }).waitFor();
    }
  },

  async "a plan is approved and started, and a new one begins"() {
    const page = await enter("planning");
    await page.getByRole("link", { name: "Mostrar o frete no pedido" }).click();
    await page.getByText("Frete calculado no servidor").waitFor();
    await shot(page, "plano");
    await page.getByRole("button", { name: "Aprovar e começar" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Máquina").selectOption("nuc-2");
    await dialog.getByRole("button", { name: "Começar" }).click();
    await page.getByText("Em construção.").waitFor();
    const parts = page.getByRole("region", { name: "Partes" });
    await parts.getByText("Na fila").first().waitFor();
    assert.equal(
      (await factory.store.getSpec(factory.specId))?.approvedBy,
      "ana",
    );

    await go(page, "planning");
    await page.getByRole("button", { name: "Novo planejamento" }).click();
    await dialog.getByLabel("Projeto").selectOption("shop");
    await dialog.getByLabel("O que você quer").fill("Quero cupom de desconto");
    await dialog.getByRole("button", { name: "Enviar" }).click();
    await page.getByRole("link", { name: "Abrir o plano" }).click();
    await page
      .getByRole("heading", { name: "Quero cupom de desconto" })
      .waitFor();
    await page.getByText("Esperando uma máquina…").waitFor();
  },

  async "costs name the origin of each value and drill down"() {
    const page = await enter("costs");
    await page.getByText("o valor de 1 de 4 tentativas").waitFor();
    for (const origin of [
      "Cobrado de verdade",
      "Estimado pelo preço de tabela",
      "Parte de uma assinatura",
      "Sem valor conhecido",
    ])
      await page.getByText(origin).first().waitFor();
    await shot(page, "custos");
    await page.getByText("Modelo", { exact: true }).click();
    await page.getByRole("button", { name: /go\/large#high/ }).click();
    await page.getByText(/em um trabalho/).waitFor();
    assert.match(page.url(), /model=go/);
  },

  async "a QA verdict shows the way a person took, with picture and video"() {
    const page = await enter("qa");
    await page
      .getByRole("link", { name: "Mostrar o frete no resumo do pedido" })
      .click();
    const failed = page.getByRole("region", {
      name: "Ser avisado de que falta o CEP",
    });
    await failed.getByText("Função ausente ou quebrada").waitFor();
    await shot(page, "qa");
    await failed.getByRole("button", { name: /1ª pessoa/ }).click();
    await failed.locator("img").first().waitFor();
    // The recording has to open under the panel's own content policy.
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video");
        return !!video && video.readyState >= 1 && !video.error;
      },
      undefined,
      { timeout: 8000 },
    );
    await shot(page, "qa-pessoa");
  },

  async "a new project, kept as suggested, takes its first request"() {
    const page = await enter("projects");
    await page.getByRole("button", { name: "Novo projeto" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nome").fill("Cafeteria");
    await dialog.getByLabel("Pasta nas máquinas").fill("/srv/cafeteria");
    await dialog
      .getByLabel("Endereço do Git")
      .fill("https://github.com/acme/cafeteria");
    await dialog.getByLabel("Modelos permitidos").fill("p/m#low");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await page.getByText("Projeto criado.").waitFor();
    await page.goto(`${factory.url}/#/ask`);
    await page.getByLabel("O pedido").fill("Descreva o repositório.");
    await page.getByRole("button", { name: "Pedir", exact: true }).click();
    await page.getByText("Pedido recebido.").waitFor();
  },

  async "search and keyboard reach any screen"() {
    const page = await enter("overview");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").waitFor();
    await page.keyboard.type("cofre");
    await dialog.getByRole("link", { name: /Cofre/ }).waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Cofre", level: 1 }).waitFor();
    await page.keyboard.press("Control+k");
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  },

  async "a theme is chosen, stays, and follows the device when automatic"() {
    const page = await enter("overview");
    await page.evaluate(() => localStorage.removeItem("factory.theme"));
    const plain = await open();
    await signIn(plain);
    await go(plain, "appearance");
    const background = () =>
      plain.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const seen = new Set<string>();
    for (const theme of ["Claro", "Escuro", "Conforto"]) {
      await plain.getByText(theme, { exact: true }).first().click();
      seen.add(await background());
      await shot(plain, `tema-${theme.toLowerCase()}`);
    }
    assert.equal(seen.size, 3);
    const comfort = await background();
    await plain.reload();
    await plain.getByRole("heading", { level: 1 }).first().waitFor();
    assert.equal(await background(), comfort);
    await plain.getByText("Automático", { exact: true }).click();
    await plain.emulateMedia({ colorScheme: "light" });
    const light = await background();
    await plain.emulateMedia({ colorScheme: "dark" });
    await plain.waitForFunction(
      (before) => getComputedStyle(document.body).backgroundColor !== before,
      light,
    );
  },
};

/** Every screen, in every theme, on a phone and on a computer. */
async function inspect(theme: string, width: number) {
  const page = await enter("overview", {
    theme,
    width,
    height: width < 700 ? 844 : 900,
  });
  await page.evaluate(() => 0);
  const found: string[] = [];
  for (const path of everyScreen()) {
    await go(page, path);
    await page.waitForTimeout(150);
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    );
    if (extra > 0) found.push(`${path} overflows by ${extra}px`);
    await page.evaluate(axe.source);
    const broken = await page.evaluate(async () => {
      const { violations } = await (
        globalThis as unknown as {
          axe: {
            run(): Promise<{
              violations: { id: string; nodes: { target: unknown[] }[] }[];
            }>;
          };
        }
      ).axe.run();
      return violations.map(
        ({ id, nodes }) =>
          `${id}: ${nodes
            .map(({ target }) => target.join(" "))
            .slice(0, 3)
            .join(" | ")}`,
      );
    });
    found.push(...broken.map((text) => `${path} ${text}`));
    if (width < 700 || theme !== "light")
      await shot(
        page,
        `${theme}-${width}-${path.replace(/\W+/g, "-").slice(0, 20)}`,
      );
  }
  assert.deepEqual(found, [], `${theme} at ${width}px`);
}
journeys["every screen fits and is accessible in every theme"] = async () => {
  const results = await Promise.allSettled([
    // The narrowest phone and a tablet change the layout, not the colours.
    inspect("light", 320),
    inspect("light", 820),
    ...["light", "dark", "comfort"].flatMap((theme) =>
      [390, 1440].map((width) => inspect(theme, width)),
    ),
  ]);
  const broken = results.flatMap((result) =>
    result.status === "rejected" ? [String(result.reason)] : [],
  );
  assert.deepEqual(broken, []);
};

const only = process.argv[process.argv.indexOf("--only") + 1];
const chosen = Object.entries(journeys).filter(
  ([name]) => !process.argv.includes("--only") || name.includes(only!),
);
let failed = 0;
try {
  // Journeys share IntraCode and each leaves state behind, so they run in order.
  for (const [name, journey] of chosen) {
    const from = performance.now();
    problems.length = 0;
    try {
      await journey();
      assert.deepEqual(problems, []);
      console.log(
        `ok   ${name} ${((performance.now() - from) / 1000).toFixed(1)}s`,
      );
    } catch (error) {
      failed += 1;
      console.error(
        `FAIL ${name}\n${error instanceof Error ? error.message : error}`,
      );
      if (problems.length) console.error(problems.join("\n"));
    } finally {
      await Promise.all(browser.contexts().map((context) => context.close()));
    }
  }
} finally {
  await browser.close();
  await factory.stop();
}
process.exit(failed ? 1 : 0);
