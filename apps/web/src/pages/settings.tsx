import { useState } from "react";
import { post, refresh, useResource } from "../api";
import { Glyph } from "../icons";
import { ACTOR, type Failure, failureOf } from "../operations";
import { useRoute } from "../router";
import { say } from "../toast";
import {
  Button,
  Empty,
  Field,
  Fold,
  Group,
  Loaded,
  Note,
  Page,
  Problem,
  Row,
  Search,
  Section,
  Sheet,
  Time,
} from "../ui";
import { capital, count } from "../words";

interface Setting {
  name: string;
  group: string;
  description: string;
  default: string | null;
  example: string | null;
  value: string | null;
  secret: boolean;
  isSet: boolean;
  source: "file" | "environment" | "default";
  editable: boolean;
  /** Why it cannot be changed here. */
  reason: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  /** Saved, and not in use until the Orchestrator starts again. */
  pending: boolean;
}
interface Settings {
  editable: boolean;
  reason: string | null;
  settings: Setting[];
}

const SOURCES = {
  file: "definido no painel",
  environment: "definido no servidor",
  default: "valor padrão",
};

function SettingSheet({
  setting,
  onClose,
}: {
  setting: Setting;
  onClose(): void;
}) {
  const [value, setValue] = useState(setting.value ?? "");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  async function save(next: string | null) {
    setSending(true);
    setFailure(null);
    try {
      await post("/api/factory/settings", {
        name: setting.name,
        value: next,
        actor: ACTOR,
      });
      refresh();
      say("Ajuste salvo. Vale quando a IntraCode reiniciar.");
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title="Mudar o ajuste"
      onClose={onClose}
      onSubmit={() => void save(value)}
      action={
        <button type="submit" className="go" disabled={sending}>
          {sending ? "Salvando…" : "Salvar"}
        </button>
      }
    >
      <p className="quote">
        <code>{setting.name}</code>
        <br />
        {setting.description}
      </p>
      {failure && <Problem {...failure} />}
      <Field
        label={setting.secret ? "Novo valor" : "Valor"}
        hint={
          setting.default
            ? `Sem um valor seu, vale: ${setting.default}`
            : undefined
        }
        placeholder={setting.example ?? undefined}
        secret={setting.secret}
        required
        value={value}
        onChange={setValue}
      />
      {setting.source === "file" && (
        <Button
          tone="danger"
          disabled={sending}
          onClick={() => void save(null)}
        >
          Voltar ao padrão
        </Button>
      )}
    </Sheet>
  );
}

/** What each group decides, for who does not know the names by heart. */
const ABOUT: Record<string, string> = {
  GitHub: "A conta e a frequência com que a IntraCode olha o GitHub",
  "Modelo de decisão": "O modelo que classifica pedidos, e as chaves dele",
  Orchestrator: "Prazos e limites do serviço central",
  Runner: "O que cada máquina aceita e por quanto tempo espera",
  Limpeza: "Quando apagar o que já foi guardado",
  "Programas e Sandbox": "Onde e com que isolamento os agentes rodam",
  Acesso: "Quem entra na IntraCode",
  "Cofre e banco": "Onde ficam a chave do Cofre e os registros",
};

function Entry({
  entry,
  editable,
  onChange,
}: {
  entry: Setting;
  editable: boolean;
  onChange(): void;
}) {
  const where = entry.pending ? "espera reiniciar" : SOURCES[entry.source];
  const value = entry.secret
    ? entry.isSet
      ? "Definido, e escondido"
      : null
    : (entry.value ?? entry.default);
  return (
    <Fold
      mark={
        <Glyph
          name={entry.pending ? "s-wait" : entry.isSet ? "s-ok" : "s-todo"}
        />
      }
      title={<code>{entry.name}</code>}
      text={value ? `${value} · ${where}` : "Sem valor"}
    >
      <p>{entry.description}</p>
      {entry.updatedBy && entry.updatedAt && (
        <p>
          Mudado por {entry.updatedBy} <Time at={entry.updatedAt} />.
        </p>
      )}
      {editable && entry.editable ? (
        <div className="dc-act">
          <Button
            aria-label={`${entry.isSet ? "Mudar" : "Preencher"} ${entry.name}`}
            onClick={onChange}
          >
            {entry.isSet ? "Mudar" : "Preencher"}
          </Button>
        </div>
      ) : (
        entry.reason && (
          <p>
            <b className="cl">Só muda no servidor:</b> {entry.reason}.
          </p>
        )
      )}
    </Fold>
  );
}

export function FactorySettings() {
  const { id } = useRoute();
  const settings = useResource<Settings>("/api/factory/settings");
  const [query, setQuery] = useState("");
  const [changing, setChanging] = useState<Setting | null>(null);
  const needle = query.trim().toLowerCase();
  const all = settings.data?.settings ?? [];
  const groups = [...new Set(all.map(({ group }) => group))];
  const found = all.filter((entry) =>
    id
      ? entry.group === id
      : `${entry.name} ${entry.description}`.toLowerCase().includes(needle),
  );
  const pending = all.filter((entry) => entry.pending).length;
  const list = (data: Settings, entries: Setting[]) => (
    <Group lead="glyphs">
      {entries.map((entry) => (
        <Entry
          key={entry.name}
          entry={entry}
          editable={data.editable}
          onChange={() => setChanging(entry)}
        />
      ))}
    </Group>
  );
  return (
    <Page
      title={id ?? "Ajustes da IntraCode"}
      eyebrow={id && "Ajustes da IntraCode"}
      lead={
        id
          ? ABOUT[id] && `${ABOUT[id]}.`
          : "As variáveis de ambiente da própria IntraCode, neste servidor. As do seu produto ficam em Variáveis."
      }
    >
      <Loaded resource={settings}>
        {(data) => (
          <>
            {!data.editable && (
              <Note glyph="s-no">
                <p>
                  <b>Aqui você só pode ler.</b> {data.reason}
                </p>
              </Note>
            )}
            {pending > 0 && (
              <Note glyph="s-wait">
                <p>
                  <b>
                    {capital(count(pending))}{" "}
                    {pending > 1 ? "ajustes esperam" : "ajuste espera"}
                  </b>{" "}
                  a IntraCode reiniciar.
                </p>
              </Note>
            )}
            {id ? (
              <Section title="Variáveis">{list(data, found)}</Section>
            ) : (
              <>
                <div className="tools">
                  <Search
                    label="Buscar um ajuste"
                    value={query}
                    onChange={setQuery}
                  />
                </div>
                {!needle ? (
                  <Group>
                    {groups.map((group) => {
                      const own = all.filter((entry) => entry.group === group);
                      const set = own.filter(({ isSet }) => isSet).length;
                      return (
                        <Row
                          key={group}
                          title={capital(group)}
                          text={ABOUT[group]}
                          value={
                            set
                              ? `${set} ${set > 1 ? "definidos" : "definido"}`
                              : "Padrão"
                          }
                          href={`#/settings/${encodeURIComponent(group)}`}
                        />
                      );
                    })}
                  </Group>
                ) : found.length ? (
                  list(data, found)
                ) : (
                  <Empty>Nada com “{query}”.</Empty>
                )}
              </>
            )}
          </>
        )}
      </Loaded>
      {changing && (
        <SettingSheet setting={changing} onClose={() => setChanging(null)} />
      )}
    </Page>
  );
}
