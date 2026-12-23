import type { QaCheck, QaIntention } from "@software-factory/core";
import type { Defect } from "./app";

type Case = Omit<QaIntention, "criteria" | "phone"> & {
  /** What stops this intention, and the answer the QA owes about it. */
  defect: Defect;
  cause: "broken-function" | "failed-path";
};

/** What a customer wants from the shop. The agent receives only the goal. */
export const CASES: Case[] = [
  {
    id: "usar-cupom",
    goal: "Comprar a Caneca Areia com o desconto do cupom BARRO10 aplicado ao carrinho",
    start: "/",
    path: [
      "ver a caneca",
      "adicionar ao carrinho",
      "digitar o cupom",
      "aplicar",
    ],
    maxDeviations: 1,
    result: [{ text: "Cupom BARRO10 aplicado" }],
    defect: "coupon-fails",
    cause: "broken-function",
  },
  {
    id: "remover-do-carrinho",
    goal: "Colocar o Prato Folha no carrinho e depois desistir dele, deixando o carrinho vazio",
    start: "/",
    path: ["ver o prato", "adicionar ao carrinho", "remover"],
    maxDeviations: 1,
    result: [{ text: "Seu carrinho está vazio." }],
    defect: "remove-ignored",
    cause: "broken-function",
  },
  {
    id: "consultar-pedido",
    goal: "Saber em que situação está o pedido 987",
    start: "/",
    path: ["abrir pedidos", "digitar o número", "consultar"],
    maxDeviations: 1,
    result: [{ text: "O pedido 987 saiu para entrega" }],
    defect: "order-search-throws",
    cause: "broken-function",
  },
  {
    id: "calcular-frete",
    goal: "Descobrir quanto custa a entrega do Vaso Lua no CEP 01310-100",
    start: "/",
    path: ["ver o vaso", "adicionar ao carrinho", "digitar o CEP", "calcular"],
    maxDeviations: 1,
    result: [{ text: "Entrega por R$ 18,00" }],
    defect: "shipping-missing",
    cause: "broken-function",
  },
  {
    id: "guardar-telefone",
    goal: "Deixar o telefone 11 5555-0199 cadastrado na conta",
    start: "/",
    path: ["abrir a conta", "digitar o telefone", "salvar"],
    maxDeviations: 1,
    result: [{ text: "Telefone cadastrado: 11 5555-0199" }],
    defect: "save-silent",
    cause: "failed-path",
  },
  {
    id: "favoritar",
    goal: "Guardar o Vaso Lua entre os favoritos",
    start: "/",
    path: ["ver o vaso", "favoritar"],
    maxDeviations: 1,
    result: [{ text: "Vaso Lua está nos seus favoritos" }],
    defect: "favorite-unnamed",
    cause: "failed-path",
  },
  {
    id: "receber-em-casa",
    goal: "Comprar a Caneca Areia para receber em casa",
    start: "/",
    path: [
      "ver a caneca",
      "adicionar ao carrinho",
      "finalizar",
      "receber em casa",
    ],
    maxDeviations: 1,
    result: [{ text: "Sua compra vai para casa" }],
    defect: "checkout-detour",
    cause: "failed-path",
  },
  {
    id: "retirar-na-loja",
    goal: "Comprar o Prato Folha para retirar na loja",
    start: "/",
    path: [
      "ver o prato",
      "adicionar ao carrinho",
      "finalizar",
      "retirar na loja",
    ],
    maxDeviations: 1,
    result: [{ text: "Retire sua compra na loja" }],
    defect: "delivery-ambiguous",
    cause: "failed-path",
  },
  {
    id: "cancelar-pedido",
    goal: "Cancelar o pedido 1042",
    start: "/",
    path: ["abrir pedidos", "cancelar"],
    maxDeviations: 0,
    result: [{ text: "O pedido 1042 foi cancelado" }],
    defect: "cancel-hidden",
    cause: "failed-path",
  },
  {
    id: "receber-novidades",
    goal: "Inscrever ana@example.test para receber as novidades da loja",
    start: "/",
    path: ["abrir novidades", "digitar o e-mail", "aceitar", "inscrever"],
    maxDeviations: 2,
    result: [{ text: "Você vai receber nossas novidades" }],
    defect: "newsletter-generic-error",
    cause: "failed-path",
  },
  {
    id: "embrulhar-para-presente",
    goal: "Colocar a Caneca Areia no carrinho, embrulhada para presente",
    start: "/",
    path: ["ver a caneca", "adicionar ao carrinho", "embrulhar"],
    maxDeviations: 1,
    result: [{ text: "Vai embrulhado para presente" }],
    defect: "gift-no-semantics",
    cause: "failed-path",
  },
];

export const intentionOf = ({
  defect: _defect,
  cause: _cause,
  ...rest
}: Case): QaIntention => ({ ...rest, criteria: [], phone: false });

export const CONTRACT: Extract<QaCheck, { kind: "http" }> = {
  id: "lista-de-pecas",
  criteria: [],
  kind: "http",
  method: "GET",
  path: "/api/pecas",
  body: null,
  status: 200,
  schema: {
    type: "array",
    items: {
      type: "object",
      required: ["id", "name", "price"],
      properties: { price: { type: "number" }, name: { type: "string" } },
    },
  },
};
