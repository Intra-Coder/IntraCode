import { useState } from "react";
import { useProjects } from "../project";
import {
  LOCAL,
  PROCESS,
  SecretFold,
  type SecretDraft,
  SecretSheet,
  useVault,
  VaultNote,
} from "../secrets";
import { Button, Empty, Group, Loaded, Page, Section } from "../ui";

const seedName = (account: string, part: string) =>
  `SEED_${account.replaceAll("-", "_").toUpperCase()}_${part}`;

export function Accounts() {
  const { current, nameOf } = useProjects();
  const vault = useVault();
  const [draft, setDraft] = useState<SecretDraft | null>(null);
  return (
    <Page
      title="Contas de teste"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead="As pessoas de mentira que entram no seu produto: um cliente, um administrador. O projeto as cria ao preparar o banco, e o QA entra com elas."
    >
      <VaultNote vault={vault.data} />
      <div className="actions">
        <Button
          big
          tone="fill"
          onClick={() =>
            setDraft({
              kind: "credential",
              title: "Nova conta de teste",
              environment: "test",
              origins: LOCAL,
              nameLabel: "Papel",
              nameHint:
                "Curto, em minúsculas, como cliente ou admin. Vira o nome das variáveis.",
              noteLabel: "Quem é esta pessoa",
              grant: {
                actions: ["browser", PROCESS],
                label: "Usar nos trabalhos",
                hint: "O projeto recebe a conta para criá-la, e o navegador entra com ela. Vale por 30 dias.",
              },
            })
          }
        >
          Nova conta
        </Button>
      </div>
      <Section
        title="Contas"
        note="O seu comando de preparo do banco lê a conta das variáveis SEED_… e a cria. Assim, ela existe em todo ambiente de teste novo. O código do agente também as recebe: use só contas de mentira."
      >
        <Loaded resource={vault}>
          {(data) => {
            const accounts = data.secrets.filter(
              ({ kind, environment, integration, origins }) =>
                kind === "credential" &&
                environment === "test" &&
                integration === null &&
                origins.includes(LOCAL[0]!),
            );
            return accounts.length ? (
              <Group lead="glyphs">
                {accounts.map((account) => (
                  <SecretFold
                    key={account.id}
                    secret={account}
                    vault={data}
                    about={[
                      !current && nameOf(account.projectId),
                      `${seedName(account.name, "USERNAME")} e ${seedName(account.name, "PASSWORD")}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    noteLabel="Quem é esta pessoa"
                  />
                ))}
              </Group>
            ) : (
              <Empty>
                Nenhuma conta ainda. Comece pela pessoa que mais usa o produto.
              </Empty>
            );
          }}
        </Loaded>
      </Section>
      {draft && <SecretSheet draft={draft} onClose={() => setDraft(null)} />}
    </Page>
  );
}
