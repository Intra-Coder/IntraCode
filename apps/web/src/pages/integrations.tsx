import type { SecretKind } from "@software-factory/vault/seal";
import { useState } from "react";
import { Glyph } from "../icons";
import { useProjects } from "../project";
import {
  environmentName,
  SecretFold,
  SecretSheet,
  useVault,
  VaultNote,
} from "../secrets";
import type { Integration } from "../types";
import { Button, Fold, Group, Loaded, Page, Section } from "../ui";
import { capital, count } from "../words";

const EFFECTS = [
  { id: "read", title: "Só lê" },
  { id: "write", title: "Muda dados" },
  { id: "destructive", title: "Apaga dados" },
] as const;

function Service({
  service,
  onRegister,
}: {
  service: Integration;
  onRegister(): void;
}) {
  const vault = useVault().data!;
  const secrets = vault.secrets.filter(
    ({ integration }) => integration === service.id,
  );
  return (
    <Section title={service.name}>
      <p className="sub-lead">{service.purpose}</p>
      <Group lead="glyphs">
        {secrets.map((secret) => (
          <SecretFold
            key={secret.id}
            secret={secret}
            vault={vault}
            title={`Chave de ${environmentName(secret.environment).toLowerCase()}`}
            about={secret.name}
          />
        ))}
        <Fold
          mark={<Glyph name={secrets.length ? "s-on" : "s-todo"} />}
          title={
            secrets.length
              ? "O que os trabalhos podem pedir"
              : "Sem chave. Veja o que ele oferece"
          }
          text={`${capital(count(service.actions.length, true))} ações, cada uma com permissão própria`}
        >
          {EFFECTS.map(({ id, title }) => {
            const actions = service.actions.filter(
              ({ effect }) => effect === id,
            );
            return actions.length ? (
              <div key={id}>
                <p>
                  <b className="cl">{title}</b>
                </p>
                <ul className="bullets">
                  {actions.map((action) => (
                    <li key={action.name}>
                      {action.label}
                      {action.costs && ", pode gerar custo"}
                      {action.exposes && ", pode expor algo na internet"}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null;
          })}
          {service.origins && (
            <p>
              Fala só com{" "}
              {Object.entries(service.origins)
                .map(
                  ([environment, origin]) =>
                    `${origin} (${environmentName(environment).toLowerCase()})`,
                )
                .join(", ")}
              .
            </p>
          )}
        </Fold>
      </Group>
      <div className="after">
        <Button
          onClick={onRegister}
          aria-label={`Cadastrar ${secrets.length ? "outra chave" : "chave"} de ${service.name}`}
        >
          {secrets.length ? "Cadastrar outra chave" : "Cadastrar chave"}
        </Button>
      </div>
    </Section>
  );
}

export function Integrations() {
  const { current } = useProjects();
  const vault = useVault();
  const [service, setService] = useState<Integration | null>(null);
  const ready = new Set(
    vault.data?.secrets.map(({ integration }) => integration).filter(Boolean),
  );
  const services = vault.data?.integrations ?? [];
  return (
    <Page
      title="Integrações"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead={
        <>
          Serviços que os trabalhos podem usar, só pelas ações listadas e com a
          sua permissão.{" "}
          {vault.data &&
            `${capital(count(ready.size, true))} das ${count(services.length, true)} ${ready.size === 1 ? "tem" : "têm"} chave.`}
        </>
      }
    >
      <VaultNote vault={vault.data} />
      <Loaded resource={vault}>
        {() =>
          // The ones in use come first.
          services
            .toSorted(
              (a, b) => Number(ready.has(b.id)) - Number(ready.has(a.id)),
            )
            .map((entry) => (
              <Service
                key={entry.id}
                service={entry}
                onRegister={() => setService(entry)}
              />
            ))
        }
      </Loaded>
      {service && (
        <SecretSheet
          draft={{
            kind: service.secret.kind as SecretKind,
            title: service.name,
            integration: service,
            name: service.id.toLowerCase(),
          }}
          onClose={() => setService(null)}
        />
      )}
    </Page>
  );
}
