import { expect, test } from "bun:test";
import {
  environmentProblem,
  findAction,
  INTEGRATIONS,
  needsNamedRun,
} from "../index";

const actions = INTEGRATIONS.flatMap((integration) =>
  Object.entries(integration.actions).map(
    ([key, action]) => [`${integration.id}.${key}`, action] as const,
  ),
);

test.each(actions)(
  "%s declares its effect and stays on the origin",
  (name, action) => {
    expect(name).toMatch(/^[a-z0-9-]+\.[a-z0-9_]+$/);
    expect(findAction(name)?.action).toBe(action);
    const args = Object.fromEntries(
      Object.entries(action.parameters).map(([key, { pattern, example }]) => {
        expect(pattern.test(example)).toBe(true);
        // Anchored: a parameter never carries a second line.
        expect(pattern.test(`${example}\n${example}`)).toBe(false);
        return [key, example];
      }),
    );
    const { method, path } = action.request(args);
    expect(new URL(path, "https://service.test").origin).toBe(
      "https://service.test",
    );
    if (action.effect === "read") expect(method).toBe("GET");
    if (method === "DELETE") expect(action.effect).toBe("destructive");
    // Only what is optional may be left out, and it leaves no trace.
    const required = Object.fromEntries(
      Object.entries(args).filter(([key]) => action.parameters[key]!.required),
    );
    expect(action.request(required).path).not.toContain("undefined");
  },
);

test("an unknown action does not exist, also when an object has the name", () => {
  for (const name of [
    "mailpit",
    "mailpit.",
    "mailpit.constructor",
    "mailpit.read.more",
    "other.read",
  ])
    expect(findAction(name)).toBeNull();
});

test("a parameter that goes into the path cannot leave its place", () => {
  for (const [name, { parameters, request }] of actions)
    for (const [key, { pattern, example }] of Object.entries(parameters)) {
      const others = Object.fromEntries(
        Object.entries(parameters).map(([other, { example: value }]) => [
          other,
          value,
        ]),
      );
      const at = (value: string) =>
        new URL(request({ ...others, [key]: value }).path, "https://a.test");
      if (!at(example).pathname.includes(example)) continue;
      for (const escape of ["..", ".", "a/b", "a?x=1", "a#b", "%2e%2e", ""])
        expect([name, key, escape, pattern.test(escape)]).toEqual([
          name,
          key,
          escape,
          false,
        ]);
    }
});

test("a text parameter cannot add another one to the query", () => {
  const { path } = findAction("asaas.payments")!.action.request({
    reference: "a&status=RECEIVED",
  });
  expect([...new URL(path, "https://a.test").searchParams]).toEqual([
    ["externalReference", "a&status=RECEIVED"],
    ["limit", "20"],
  ]);
});

test("costs, exposure and losses outside of a test need a grant for the Run", () => {
  const named = (name: string, environment: string) =>
    needsNamedRun(findAction(name)!.action, environment);
  expect(named("cloudflare.dns_create", "test")).toBe(true);
  expect(named("cloudflare.dns_delete", "staging")).toBe(true);
  expect(named("mailpit.delete", "staging")).toBe(true);
  expect(named("mailpit.delete", "test")).toBe(false);
  expect(named("asaas.confirm", "test")).toBe(false);
  expect(named("stripe.payments", "production")).toBe(false);
  expect(needsNamedRun({ effect: "write", costs: true }, "test")).toBe(true);
});

test("a sandbox outside of this network always has an end and brings no secret", () => {
  const create = (name: string, args = {}) =>
    findAction(name)!.action.request(args);
  expect(create("homemade.create").body).toMatchObject({
    ttlMinutes: 30,
    onTimeout: "delete",
    size: "tiny",
  });
  expect(create("instabox.create", { minutes: "15" }).body).toMatchObject({
    deleteAfterSeconds: 900,
    vault: false,
    secrets: [],
  });
  for (const id of ["homemade", "instabox"]) {
    const { minutes } = findAction(`${id}.create`)!.action.parameters;
    for (const value of ["0", "121", "1440", "", "-1", "1.5"])
      expect([value, minutes!.pattern.test(value)]).toEqual([value, false]);
    expect(needsNamedRun(findAction(`${id}.create`)!.action, "test")).toBe(
      true,
    );
  }
  // The service deletes only what the request names twice.
  const machine = `m_${"a2".repeat(13)}`;
  expect(create("instabox.delete", { machine }).headers).toMatchObject({
    "x-confirm-delete": machine,
  });
  // A repeated key would answer with the machine of another Run.
  expect(create("instabox.create").headers).not.toEqual(
    create("instabox.create").headers,
  );
});

test("a key of production is not taken for a test key", () => {
  const problem = (id: string, environment: string, token: string) =>
    environmentProblem(id, environment, { token });
  expect(problem("stripe", "test", "sk_live_x1")).toMatch(/não é de teste/);
  expect(problem("stripe", "staging", "rk_live_x1")).toMatch(/não é de teste/);
  expect(problem("asaas", "test", "$aact_prod_x1")).toMatch(/não é de teste/);
  // A format that nobody foresaw is refused too.
  expect(problem("stripe", "test", "outra-chave")).not.toContain("outra-chave");
  expect(problem("stripe", "test", "rk_test_x1")).toBeNull();
  expect(problem("asaas", "staging", "$aact_hmlg_x1")).toBeNull();
  expect(problem("stripe", "production", "sk_live_x1")).toBeNull();
  expect(environmentProblem(null, "test", {})).toBeNull();
});

const ORIGIN = "https://service.test";
test.each<[string, unknown, unknown]>([
  [
    "stripe.payment",
    {
      id: "pi_1",
      status: "requires_payment_method",
      client_secret: "pi_1_secret_canario",
      receipt_email: "ana@example.test",
      last_payment_error: {
        code: "card_declined",
        payment_method: { id: "pm" },
      },
    },
    {
      id: "pi_1",
      status: "requires_payment_method",
      error: { code: "card_declined" },
    },
  ],
  [
    "cloudflare.deployments",
    {
      result: [
        {
          id: "d1",
          url: "https://d1.loja.pages.dev",
          env_vars: { TOKEN: { value: "canario" } },
          latest_stage: { name: "build", status: "failure" },
        },
      ],
    },
    [
      {
        id: "d1",
        url: "https://d1.loja.pages.dev",
        stage: { name: "build", status: "failure" },
      },
    ],
  ],
  [
    "sentry.event",
    {
      title: "TypeError",
      user: { email: "ana@example.test" },
      entries: [
        { type: "request", data: { cookies: [["sessao", "canario"]] } },
        {
          type: "exception",
          data: {
            values: [
              {
                type: "TypeError",
                value: "x is undefined",
                stacktrace: {
                  frames: [
                    { filename: "a.ts", lineNo: 7, vars: { senha: "canario" } },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
    {
      title: "TypeError",
      exceptions: [
        {
          type: "TypeError",
          value: "x is undefined",
          frames: [{ filename: "a.ts", lineNo: 7 }],
        },
      ],
    },
  ],
  [
    "webhook-tester.requests",
    [
      {
        method: "POST",
        url: "http://service.test/s1",
        client_address: "127.0.0.1",
        captured_at_unix_milli: 0,
        request_payload_base64: Buffer.from('{"pedido":41}').toString("base64"),
        headers: [
          { name: "Authorization", value: "canario" },
          { name: "X-Signature", value: "s1" },
        ],
      },
    ],
    [
      {
        method: "POST",
        url: "http://service.test/s1",
        at: "1970-01-01T00:00:00.000Z",
        headers: [{ name: "X-Signature", value: "s1" }],
        body: '{"pedido":41}',
      },
    ],
  ],
  [
    "homemade.create",
    {
      sandbox: {
        id: "sbx1",
        state: "booting",
        env: { TOKEN: "canario" },
        network: {},
      },
    },
    { id: "sbx1", state: "booting" },
  ],
  [
    "instabox.list",
    {
      machines: [
        { id: "m1", state: "running", metadata: {}, orgId: "canario" },
      ],
    },
    [{ id: "m1", state: "running" }],
  ],
  [
    "webhook-tester.create",
    { uuid: "s1" },
    { session: "s1", url: "https://service.test/s1" },
  ],
])("%s answers only with what the agent needs", (name, body, expected) => {
  expect(findAction(name)!.action.result!(body, ORIGIN)).toEqual(expected);
});

test("a message id cannot address something else in Mailpit", () => {
  const { pattern } = findAction("mailpit.read")!.action.parameters.id!;
  for (const id of ["../info", "a/b", "a?x=1", ""])
    expect(pattern.test(id)).toBe(false);
});

test("reading a message keeps its text and links only", () => {
  const { result } = findAction("mailpit.read")!.action;
  expect(
    result!(
      {
        ID: "m1",
        From: { Address: "loja@example.test" },
        To: [{ Address: "ana@example.test" }],
        Subject: "Confirme",
        Text: "Código 123456",
        HTML: '<a href="https://shop.test/c?a=1&amp;b=2">ok</a>',
        Attachments: [],
      },
      ORIGIN,
    ),
  ).toEqual({
    id: "m1",
    from: "loja@example.test",
    to: ["ana@example.test"],
    subject: "Confirme",
    date: undefined,
    text: "Código 123456",
    links: ["https://shop.test/c?a=1&b=2"],
  });
});
