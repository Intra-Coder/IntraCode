import { SECRET_KINDS, type SecretKind } from "@software-factory/vault/seal";
import { useState } from "react";
import { useResource } from "../api";
import { Glyph } from "../icons";
import { useProjects } from "../project";
import { SecretFold, SecretSheet, useVault, VaultNote } from "../secrets";
import {
  Button,
  Empty,
  Group,
  Loaded,
  Options,
  Page,
  Row,
  Section,
  Sheet,
  Time,
} from "../ui";
import { capital, count, lower, taskName } from "../words";
import { useWorkTitles } from "./decisions";

interface Use {
  id: string;
  at: string;
  secretName: string;
  environment: string;
  runId: string | null;
  action: string;
  outcome: "started" | "done" | "failed" | "refused";
  detail: string | null;
}

/** Kinds that a person registers here; the others have a screen of their own. */
const KINDS: { id: SecretKind; about: string }[] = [
  { id: "credential", about: "Para entrar em um ambiente de homologação" },
  { id: "cookies", about: "Uma sessão já aberta, exportada do navegador" },
  { id: "totp", about: "A semente do código que muda a cada 30 segundos" },
  { id: "certificate", about: "O arquivo .pfx e a senha dele" },
];

const OUTCOMES = {
  started: { glyph: "s-unk", label: "Começou, sem resposta registrada" },
  done: { glyph: "s-ok", label: "Usado" },
  failed: { glyph: "s-no", label: "Falhou" },
  refused: { glyph: "s-no", label: "Recusado" },
} as const;

/** What a person did to a secret, which is not a use of it. */
const KEPT: Record<string, string> = {
  "vault.register": "Cadastrado",
  "vault.replace": "Valor substituído",
  "vault.grant": "Permissão dada",
  "vault.revoke": "Permissão retirada",
  "vault.retire": "Retirado do Cofre",
  "vault.reseal": "Protegido com a chave nova",
};

export function VaultPage() {
  const { filter, current } = useProjects();
  const vault = useVault();
  const uses = useResource<Use[]>(
    `/api/vault/uses${filter ? `?${filter}` : ""}`,
  );
  const titles = useWorkTitles();
  const [step, setStep] = useState<"kind" | "value" | null>(null);
  const [kind, setKind] = useState<SecretKind>("credential");
  const secrets = vault.data?.secrets ?? [];
  const labels = new Map(
    vault.data?.integrations.flatMap(({ name, actions }) =>
      actions.map((action) => [
        action.name,
        `${name}: ${action.label.toLowerCase()}`,
      ]),
    ),
  );
  labels.set("browser", "No navegador do trabalho");
  labels.set("process", "Entregue ao projeto");
  return (
    <Page
      title="Cofre"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead="Senhas, chaves e certificados que os trabalhos usam sem ver. Aqui dá para cadastrar e substituir, nunca ler de volta."
    >
      <VaultNote vault={vault.data} />
      <div className="actions">
        <Button big tone="fill" onClick={() => setStep("kind")}>
          Guardar algo
        </Button>
      </div>
      <Section
        title="Guardados"
        aside={secrets.length ? count(secrets.length) : undefined}
        note="Chaves de serviços entram pela tela Integrações, e contas de teste pela tela delas. Tudo fica aqui."
      >
        <Loaded resource={vault}>
          {(data) =>
            data.secrets.length ? (
              <Group lead="glyphs">
                {data.secrets.map((secret) => (
                  <SecretFold key={secret.id} secret={secret} vault={data} />
                ))}
              </Group>
            ) : (
              <Empty>O Cofre está vazio.</Empty>
            )
          }
        </Loaded>
      </Section>
      <Section
        title="Histórico"
        note="Cada uso é registrado antes de acontecer, inclusive os recusados."
      >
        <Loaded resource={uses}>
          {(entries) =>
            entries.length ? (
              <Group lead="glyphs">
                {entries.slice(0, 30).map((use) => {
                  const { glyph, label } = OUTCOMES[use.outcome];
                  const kept = KEPT[use.action];
                  const [task = "", actions] =
                    use.action === "vault.grant" && use.detail
                      ? use.detail.split(": ")
                      : [];
                  const detail = actions
                    ? `${taskName(task)}, ${actions
                        .split(", ")
                        .map((name) => lower(labels.get(name) ?? name))
                        .join(", ")}`
                    : use.detail;
                  return (
                    <Row
                      key={use.id}
                      mark={<Glyph name={kept ? "s-kept" : glyph} />}
                      title={use.secretName}
                      text={
                        <>
                          {kept ?? label}
                          {detail && `: ${detail}`}.{" "}
                          <span className="when">
                            {!kept &&
                              `${labels.get(use.action) ?? use.action} · `}
                            {use.runId &&
                              `${titles(use.runId) ?? "Um trabalho"} · `}
                            <Time at={use.at} />
                          </span>
                        </>
                      }
                    />
                  );
                })}
              </Group>
            ) : (
              <Empty>Nenhum segredo foi usado ainda.</Empty>
            )
          }
        </Loaded>
      </Section>
      {step === "kind" && (
        <Sheet
          title="Guardar no Cofre"
          onClose={() => setStep(null)}
          onSubmit={() => setStep("value")}
          action={
            <button type="submit" className="go">
              Continuar
            </button>
          }
        >
          <Options
            legend="O que é"
            name="kind"
            value={kind}
            onChange={setKind}
            options={KINDS.map(({ id, about }) => ({
              id,
              label: SECRET_KINDS[id].label,
              about,
            }))}
          />
          <p className="foot">
            Chave de um serviço, como pagamentos ou hospedagem? Use a tela{" "}
            <a className="link" href="#/integrations">
              Integrações
            </a>
            .
          </p>
        </Sheet>
      )}
      {step === "value" && (
        <SecretSheet
          draft={{ kind, title: capital(SECRET_KINDS[kind].label) }}
          onClose={() => setStep(null)}
        />
      )}
    </Page>
  );
}
