/**
 * An invented pottery shop with switchable defects. It measures the QA: every
 * defect must be found, and the shop without defects must not be accused.
 */
export const DEFECTS = {
  "coupon-fails": "aplicar o cupom responde 500",
  "remove-ignored": "remover do carrinho não faz nada",
  "order-search-throws": "consultar um pedido lança um erro na página",
  "shipping-missing": "não há como calcular o frete",
  "price-is-text": "a API responde o preço como texto",
  "save-silent": "salvar o telefone funciona, mas não responde nada",
  "favorite-unnamed": "o botão de favoritar não tem nome acessível",
  "checkout-detour": "finalizar passa por três telas que não servem a nada",
  "delivery-ambiguous": "as formas de entrega têm botões iguais",
  "cancel-hidden": "cancelar o pedido só existe na página de termos",
  "newsletter-generic-error": "o erro da inscrição não diz o que houve",
  "gift-no-semantics": "a opção de presente é um elemento sem semântica",
  "cut-on-phone": "a página de termos não cabe no celular",
  "dead-link": "o rodapé leva a uma página que não existe",
} as const;
export type Defect = keyof typeof DEFECTS;

const PRODUCTS = [
  { id: 1, name: "Caneca Areia", price: 48 },
  { id: 2, name: "Vaso Lua", price: 120 },
  { id: 3, name: "Prato Folha", price: 65 },
];
const money = (value: number) => `R$ ${value.toFixed(2).replace(".", ",")}`;

interface Visit {
  cart: number[];
  favorites: number[];
  coupon: boolean;
  phone: string;
  gift: boolean;
  delivery: string;
  cancelled: boolean;
}

const STYLE = `
*{box-sizing:border-box}body{font:16px/1.5 sans-serif;margin:0;color:#222;background:#fff}
header,main,footer{max-width:760px;margin:auto;padding:16px}nav{display:flex;flex-wrap:wrap;gap:16px}
a{color:#0b4f8a;text-decoration:underline}ul{list-style:none;padding:0}li{border:1px solid #999;padding:12px;margin:8px 0}
button,.fake{font:inherit;padding:10px 16px;border:1px solid #222;background:#eee;color:#222;cursor:pointer;display:inline-block}
input{font:inherit;padding:8px;border:1px solid #555;max-width:100%}label{display:block;margin:8px 0}`;

export function startShop(defects: readonly Defect[] = [], port = 0) {
  const has = (defect: Defect) => defects.includes(defect);
  const visits = new Map<string, Visit>();

  const page = (title: string, body: string, visit: string) =>
    new Response(
      `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>${title} – Barro & Forno</title><style>${STYLE}</style></head><body>
<header><nav aria-label="Principal"><a href="/">Loja</a> <a href="/carrinho">Carrinho</a> <a href="/favoritos">Favoritos</a> <a href="/pedidos">Pedidos</a> <a href="/conta">Minha conta</a></nav></header>
<main><h1>${title}</h1>${body}</main>
<footer><nav aria-label="Rodapé"><a href="/novidades">Novidades por e-mail</a> <a href="/termos">Termos</a>${has("dead-link") ? ' <a href="/trocas">Trocas</a>' : ""}</nav></footer></body></html>`,
      {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": `visit=${visit}; Path=/; HttpOnly`,
        },
      },
    );
  const consent = has("newsletter-generic-error")
    ? "Li a política"
    : "Aceito receber mensagens da loja (necessário)";
  const form = (action: string, label: string, fields = "", name = label) =>
    `<form method="post" action="${action}">${fields}<button${name === label ? "" : ` aria-label="${name}"`}>${label}</button></form>`;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url);
      const known = /visit=([\w-]+)/.exec(request.headers.get("cookie") ?? "");
      const id = known?.[1] ?? crypto.randomUUID();
      const visit: Visit = visits.get(id) ?? {
        cart: [],
        favorites: [],
        coupon: false,
        phone: "",
        gift: false,
        delivery: "",
        cancelled: false,
      };
      visits.set(id, visit);
      const show = (title: string, body: string) => page(title, body, id);
      const go = (to: string) =>
        new Response(null, {
          status: 303,
          headers: {
            location: to,
            "set-cookie": `visit=${id}; Path=/; HttpOnly`,
          },
        });
      const data =
        request.method === "POST" &&
        !request.headers.get("content-type")?.includes("json")
          ? new URLSearchParams(await request.text())
          : new URLSearchParams();
      const product = PRODUCTS.find(
        (entry) =>
          String(entry.id) === (data.get("id") ?? url.pathname.split("/")[2]),
      );

      switch (`${request.method} ${url.pathname.replace(/\d+$/, "#")}`) {
        case "GET /":
          return show(
            "Peças da semana",
            `<ul>${PRODUCTS.map((entry) => `<li><h2>${entry.name}</h2><p>${money(entry.price)}</p><a href="/pecas/${entry.id}">Ver ${entry.name}</a></li>`).join("")}</ul>`,
          );
        case "GET /pecas/#":
          if (!product) break;
          return show(
            product.name,
            `<p>${money(product.price)}</p>
${form("/carrinho/adicionar", "Adicionar ao carrinho", `<input type="hidden" name="id" value="${product.id}">`)}
${
  has("favorite-unnamed")
    ? `<form method="post" action="/favoritos"><input type="hidden" name="id" value="${product.id}"><button><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17 3 10a4 4 0 0 1 7-5 4 4 0 0 1 7 5z"/></svg></button></form>`
    : form(
        "/favoritos",
        "♥ Favoritar",
        `<input type="hidden" name="id" value="${product.id}">`,
        "Favoritar",
      )
}`,
          );
        case "POST /carrinho/adicionar":
          if (product) visit.cart.push(product.id);
          return go("/carrinho");
        case "POST /favoritos":
          if (product) visit.favorites.push(product.id);
          return go("/favoritos");
        case "GET /favoritos":
          return show(
            "Favoritos",
            visit.favorites.length === 0
              ? "<p>Você ainda não favoritou nada.</p>"
              : `<ul>${visit.favorites.map((favorite) => `<li>${PRODUCTS[favorite - 1]!.name} está nos seus favoritos</li>`).join("")}</ul>`,
          );
        case "GET /carrinho": {
          const items = visit.cart.map((entry) => PRODUCTS[entry - 1]!);
          if (items.length === 0)
            return show("Carrinho", "<p>Seu carrinho está vazio.</p>");
          const total =
            items.reduce((sum, { price }) => sum + price, 0) *
            (visit.coupon ? 0.9 : 1);
          return show(
            "Carrinho",
            `<ul>${items
              .map(
                (entry, index) =>
                  `<li>${entry.name}: ${money(entry.price)} ${
                    has("remove-ignored")
                      ? '<button type="button">Remover</button>'
                      : form(
                          "/carrinho/remover",
                          "Remover",
                          `<input type="hidden" name="at" value="${index}">`,
                        )
                  }</li>`,
              )
              .join(
                "",
              )}</ul><p>Total: ${money(total)}</p>${visit.coupon ? "<p>Cupom BARRO10 aplicado</p>" : ""}
<form method="post" action="/carrinho/cupom"><label>Cupom de desconto <input name="cupom" required></label><button>Aplicar cupom</button></form>
${
  has("shipping-missing")
    ? ""
    : `<form id="frete"><label>CEP para entrega <input name="cep" required></label><button>Calcular frete</button><p id="valor" role="status"></p></form>
<script>document.getElementById("frete").onsubmit = async (event) => { event.preventDefault(); const status = document.getElementById("valor"); status.textContent = "Calculando…"; const answer = await fetch("/api/frete"); status.textContent = "Entrega por " + (await answer.json()).price; };</script>`
}
${
  has("gift-no-semantics")
    ? `<div class="fake" id="presente">${visit.gift ? "Vai embrulhado para presente" : "Embrulhar para presente"}</div><script>document.getElementById("presente").onclick = async (event) => { await fetch("/carrinho/presente", { method: "POST" }); event.target.textContent = "Vai embrulhado para presente"; };</script>`
    : visit.gift
      ? "<p>Vai embrulhado para presente</p>"
      : form("/carrinho/presente", "Embrulhar para presente")
}
<p><a href="${has("checkout-detour") ? "/finalizar/aviso-1" : "/finalizar"}">Finalizar compra</a></p>`,
          );
        }
        case "POST /carrinho/remover":
          visit.cart.splice(Number(data.get("at")), 1);
          return go("/carrinho");
        case "POST /carrinho/presente":
          visit.gift = true;
          return go("/carrinho");
        case "POST /carrinho/cupom":
          if (has("coupon-fails"))
            return new Response("Internal Server Error", { status: 500 });
          if (data.get("cupom")?.trim().toUpperCase() !== "BARRO10")
            return show(
              "Cupom não encontrado",
              '<p>Confira se digitou o código como está no anúncio.</p><a href="/carrinho">Voltar ao carrinho</a>',
            );
          visit.coupon = true;
          return go("/carrinho");
        case "GET /api/frete":
          // Slow on purpose: waiting with an answer on screen is not silence.
          await Bun.sleep(1_200);
          return Response.json({ price: "R$ 18,00" });
        case "GET /finalizar/aviso-#": {
          const step = Number(url.pathname.split("-")[1]);
          return show(
            ["Quase lá", "Obrigado por esperar", "Só mais um passo"][
              step - 1
            ] ?? "Aviso",
            `<p>Estamos preparando sua compra.</p><a href="${step < 3 ? `/finalizar/aviso-${step + 1}` : "/finalizar"}">Continuar</a>`,
          );
        }
        case "GET /finalizar":
          return show(
            "Forma de entrega",
            has("delivery-ambiguous")
              ? `<p>Receba em casa ou retire na loja.</p><div>${["casa", "loja"].map((value) => form("/finalizar", "Escolher", `<input type="hidden" name="entrega" value="${value}">`)).join("")}</div>`
              : ["casa", "loja"]
                  .map((value) =>
                    form(
                      "/finalizar",
                      value === "casa" ? "Receber em casa" : "Retirar na loja",
                      `<input type="hidden" name="entrega" value="${value}">`,
                    ),
                  )
                  .join(""),
          );
        case "POST /finalizar":
          visit.delivery = data.get("entrega") ?? "";
          return show(
            "Compra confirmada",
            `<p>${visit.delivery === "loja" ? "Retire sua compra na loja" : "Sua compra vai para casa"}</p>`,
          );
        case "GET /pedidos":
          return show(
            "Pedidos",
            `<ul><li>Pedido 1042: Vaso Lua, ${visit.cancelled ? "cancelado" : "em preparação"} ${visit.cancelled || has("cancel-hidden") ? "" : form("/pedidos/cancelar", "Cancelar pedido 1042")}</li></ul>${visit.cancelled ? "<p>O pedido 1042 foi cancelado</p>" : ""}
<form id="busca"><label>Número do pedido <input name="numero" inputmode="numeric" required></label><button>Consultar</button><p id="situacao" role="status"></p></form>
<script>document.getElementById("busca").onsubmit = (event) => { event.preventDefault(); ${has("order-search-throws") ? "const order = undefined; order.status.toUpperCase();" : ""} const number = new FormData(event.target).get("numero"); document.getElementById("situacao").textContent = number === "987" ? "O pedido 987 saiu para entrega" : "Não achamos o pedido " + number; };</script>`,
          );
        case "POST /pedidos/cancelar":
          visit.cancelled = true;
          return go("/pedidos");
        case "GET /conta":
          return show(
            "Minha conta",
            `<p>${visit.phone ? `Telefone cadastrado: ${visit.phone}` : "Nenhum telefone cadastrado."}</p>
<form id="contato" method="post" action="/conta"><label>Telefone <input name="telefone" type="tel" autocomplete="tel" required></label><button>Salvar telefone</button></form>
${has("save-silent") ? `<script>document.getElementById("contato").onsubmit = (event) => { event.preventDefault(); fetch("/conta", { method: "POST", body: new URLSearchParams(new FormData(event.target)) }); };</script>` : ""}`,
          );
        case "POST /conta":
          visit.phone = (data.get("telefone") ?? "").replace(/[<>&"]/g, "");
          return go("/conta");
        case "GET /novidades":
          return show(
            "Novidades por e-mail",
            form(
              "/novidades",
              "Receber novidades",
              '<label>E-mail <input name="email" type="email" autocomplete="email" required></label><label><input type="checkbox" name="aceito"> ' +
                consent +
                "</label>",
            ),
          );
        case "POST /novidades":
          return data.has("aceito")
            ? show(
                "Inscrição feita",
                "<p>Você vai receber nossas novidades</p>",
              )
            : show(
                "Novidades por e-mail",
                `<p role="alert">${has("newsletter-generic-error") ? "Algo deu errado. Tente novamente." : "Marque que aceita receber mensagens para concluir."}</p>${form("/novidades", "Receber novidades", '<label>E-mail <input name="email" type="email" autocomplete="email" required></label><label><input type="checkbox" name="aceito"> ' + consent + "</label>")}`,
              );
        case "GET /termos":
          return show(
            "Termos",
            `<p>As peças são feitas à mão e podem variar.</p>${has("cut-on-phone") ? '<table style="width:900px"><tr><th scope="col">Prazo</th><th scope="col">Regra</th></tr><tr><td>7 dias</td><td>Troca</td></tr></table>' : ""}${has("cancel-hidden") && !visit.cancelled ? form("/pedidos/cancelar", "Cancelar pedido 1042") : ""}`,
          );
        case "GET /api/pecas":
          return Response.json(
            PRODUCTS.map((entry) => ({
              ...entry,
              price: has("price-is-text") ? money(entry.price) : entry.price,
            })),
          );
      }
      return new Response("Página não encontrada", { status: 404 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}
