import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useResource } from "./api";
import { DispatcherPanel } from "./dispatcher";
import { Chevron, Icon, IconSheet, type IconName, Tile } from "./icons";
import { useConnected } from "./live";
import { DETAILS, GROUPS, RunPage, SCREENS } from "./nav";
import { ChoicePage } from "./pages/choice";
import { Overview } from "./pages/overview";
import { chooseProject, projectTone, useProjects } from "./project";
import { runLink, specLink, useRoute } from "./router";
import { Toast } from "./toast";
import type { DecisionsCenter, Run, Spec } from "./types";
import { Empty, Menu, Page, Search, Sheet } from "./ui";
import { count, situation, taskName } from "./words";

const narrow = matchMedia("(max-width: 699px)");
const useNarrow = () =>
  useSyncExternalStore(
    (listener) => {
      narrow.addEventListener("change", listener);
      return () => narrow.removeEventListener("change", listener);
    },
    () => narrow.matches,
  );

/** A preference of this device that survives a reload. */
function useStored(key: string, initial: string) {
  const [value, setValue] = useState(
    () => localStorage.getItem(key) ?? initial,
  );
  return [
    value,
    (next: string) => {
      localStorage.setItem(key, next);
      setValue(next);
    },
  ] as const;
}

const Arrows = () => (
  <svg className="ud" viewBox="0 0 9 14" aria-hidden="true">
    <path d="M1.5 5 4.5 1.8 7.5 5M1.5 9l3 3.2 3-3.2" />
  </svg>
);

function ProjectSwitch() {
  const { projects, current } = useProjects();
  const option = (id: string, name: string, close: () => void) => (
    <button
      key={id}
      type="button"
      role="menuitemradio"
      aria-checked={(current?.id ?? "") === id}
      onClick={() => {
        chooseProject(id);
        close();
      }}
    >
      {name}
      <svg className="i ck" aria-hidden="true">
        <use href="#i-check" />
      </svg>
    </button>
  );
  return (
    <Menu
      label="Projetos"
      className="pswitch"
      button={
        <>
          <Tile
            icon={current ? "i-bag" : "i-box"}
            tone={current ? projectTone(current.id) : "slate"}
          />
          <span className="pn">
            <b>{current?.name ?? "Todos os projetos"}</b>
            <span>
              {current
                ? "Projeto"
                : `${projects.length} ${projects.length === 1 ? "projeto" : "projetos"}`}
              <span className="sr">. Trocar de projeto</span>
            </span>
          </span>
          <Arrows />
        </>
      }
    >
      {(close) => (
        <>
          {projects.length > 1 && option("", "Todos os projetos", close)}
          {projects.map(({ id, name }) => option(id, name, close))}
        </>
      )}
    </Menu>
  );
}

function usePending() {
  const { of } = useProjects();
  const center = useResource<DecisionsCenter>("/api/decisions-center").data;
  return center?.pendingDecisions.filter(of).length ?? 0;
}

const SHORTCUT = /Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K";

function Navigation({ page, onSearch }: { page: string; onSearch(): void }) {
  const pending = usePending();
  const connected = useConnected();
  return (
    <>
      <div className="side-top">
        <ProjectSwitch />
        <button type="button" className="sfind" onClick={onSearch}>
          <Icon name="i-search" />
          <span>Buscar</span>
          <kbd aria-hidden="true">{SHORTCUT}</kbd>
        </button>
      </div>
      {GROUPS.map(({ title, screens }, index) => (
        <div key={title}>
          <p className={index ? "sgh" : "sr"} id={`g-${index}`}>
            {title}
          </p>
          <ul className="sgroup" aria-labelledby={`g-${index}`}>
            {screens.map(({ id, label, icon, tone }) => (
              <li key={id}>
                <a
                  className="si"
                  href={`#/${id}`}
                  aria-current={id === page ? "page" : undefined}
                >
                  <Tile icon={icon} tone={tone} />
                  <span className="sl">{label}</span>
                  {id === "decisions" && pending > 0 && (
                    <>
                      <span className="badge" aria-hidden="true">
                        {pending}
                      </span>
                      <span className="sr">
                        , {count(pending, true)}{" "}
                        {pending === 1 ? "espera" : "esperam"} você
                      </span>
                    </>
                  )}
                  <Chevron />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!connected && (
        <p className="foot" role="status">
          Sem ligação ao vivo. Tentando de novo…
        </p>
      )}
    </>
  );
}

function SearchSheet({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState("");
  const { nameOf } = useProjects();
  const runs = useResource<Run[]>("/api/runs?limit=200").data ?? [];
  const specs = useResource<Spec[]>("/api/specs").data ?? [];
  const plain = (text: string) =>
    text
      .normalize("NFD")
      .replaceAll(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const needle = plain(query.trim());
  const found = [
    ...SCREENS.map(({ id, label, icon, tone }) => ({
      key: id,
      href: `#/${id}`,
      icon,
      tone,
      title: label,
      text: "",
    })),
    ...runs.map((run) => ({
      key: run.id,
      href: runLink(run.id),
      icon: "i-tray" as IconName,
      tone: "indigo",
      title: run.title,
      text: `${taskName(run.task)} · ${nameOf(run.projectId)} · ${situation(run).text}`,
    })),
    ...specs.map((spec) => ({
      key: spec.id,
      href: specLink(spec.id),
      icon: "i-list" as IconName,
      tone: "orange",
      title: spec.title,
      text: `Plano · ${nameOf(spec.projectId)}`,
    })),
  ].filter(
    ({ title, text, key }) =>
      !needle || plain(`${title} ${text} ${key}`).includes(needle),
  );
  return (
    <Sheet title="Buscar" onClose={onClose}>
      <Search
        label="Tela, trabalho ou plano"
        value={query}
        onChange={setQuery}
        autoFocus
      />
      {found.length ? (
        <ul className="group tiles">
          {found.slice(0, 30).map(({ key, href, icon, tone, title, text }) => (
            <li key={key}>
              <a className="row" href={href} onClick={onClose}>
                <Tile icon={icon} tone={tone} />
                <span className="rt">
                  <span className="t">{title}</span>
                  {text && <span className="s">{text}</span>}
                </span>
                <Chevron />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Nada com “{query}”.</Empty>
      )}
    </Sheet>
  );
}

const TABS: { id: string; label: string; icon: IconName }[] = [
  { id: "overview", label: "Resumo", icon: "i-house" },
  { id: "decisions", label: "Decisões", icon: "i-decide" },
  { id: "work", label: "Trabalhos", icon: "i-tray" },
  { id: "dispatcher", label: "Despachante", icon: "i-chat" },
  { id: "more", label: "Mais", icon: "i-more" },
];

function BottomBar({ page }: { page: string }) {
  const pending = usePending();
  const current = TABS.some(({ id }) => id === page) ? page : "more";
  return (
    <nav className="tabs" aria-label="Principal">
      {TABS.map(({ id, label, icon }) => (
        <a
          key={id}
          className="tab"
          href={`#/${id}`}
          aria-current={id === current ? "page" : undefined}
        >
          <span className="ic">
            <Icon name={icon} />
            {id === "decisions" && pending > 0 && (
              <span className="badge" aria-hidden="true">
                {pending}
              </span>
            )}
          </span>
          {label}
          {id === "decisions" && pending > 0 && (
            <span className="sr">, {count(pending, true)} esperam você</span>
          )}
        </a>
      ))}
    </nav>
  );
}

/** Where "back" leads from here. */
function backOf(page: string, id: string | null, phone: boolean) {
  const parent = DETAILS[page] ?? (id ? page : null);
  if (parent) {
    const screen = SCREENS.find((entry) => entry.id === parent);
    if (screen) return { href: `#/${parent}`, label: screen.label };
  }
  return phone && !TABS.some((tab) => tab.id === page)
    ? { href: "#/more", label: "Mais" }
    : null;
}

function Content({ page, id }: { page: string; id: string | null }) {
  if (page === "runs" && id) return <RunPage key={id} id={id} />;
  if (page === "choices" && id) return <ChoicePage key={id} id={id} />;
  // Phone tabs: on a wide window the Dispatcher and the menu are beside it.
  if (page === "dispatcher" || page === "more") return <Overview />;
  const Screen = SCREENS.find((entry) => entry.id === page)?.component;
  return Screen ? (
    <Screen />
  ) : (
    <Page title="Não encontrei esta tela">
      <p className="lead">
        <a className="link" href="#/overview">
          Ir para o Resumo
        </a>
      </p>
    </Page>
  );
}

function Column({
  page,
  id,
  phone,
  title,
  left,
  right,
  children,
}: {
  page: string;
  id: string | null;
  phone: boolean;
  title: string;
  left?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const update = () => setCollapsed(scrollY > 48);
    addEventListener("scroll", update, { passive: true });
    return () => removeEventListener("scroll", update);
  }, []);
  const back = backOf(page, id, phone);
  return (
    <div className="col" data-collapsed={collapsed}>
      <header className="bar">
        <div className="bar-in">
          <div className="bar-l">
            {left}
            {back && (
              <a className="back" href={back.href}>
                <svg viewBox="0 0 12 20" aria-hidden="true">
                  <path d="M10 2 2.4 10l7.6 8" />
                </svg>
                {back.label}
              </a>
            )}
          </div>
          <span className="bar-title" aria-hidden="true">
            {title}
          </span>
          <div className="bar-r">{right}</div>
        </div>
      </header>
      <main id="content">{children}</main>
    </div>
  );
}

export function Shell() {
  const { page, id } = useRoute();
  const phone = useNarrow();
  const [side, setSide] = useStored("factory.side", "open");
  const [chat, setChat] = useStored("factory.dispatcher", "closed");
  const [searching, setSearching] = useState(false);
  const section = DETAILS[page] ?? page;
  const title =
    SCREENS.find((entry) => entry.id === section)?.label ??
    TABS.find((tab) => tab.id === page)?.label ??
    "IntraCode";

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() === "k" &&
        (event.metaKey || event.ctrlKey) &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        setSearching(true);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  useEffect(() => {
    if (!phone && page === "dispatcher") setChat("open");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, phone]);

  const first = useRef(true);
  useEffect(() => {
    document.title = `${title} · IntraCode`;
    if (first.current) {
      first.current = false;
      return;
    }
    scrollTo(0, 0);
    document
      .querySelector<HTMLElement>("main h1")
      ?.focus({ preventScroll: true });
  }, [page, id, title]);

  const open = !phone && chat === "open";
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <>
      <IconSheet />
      <a
        className="skip"
        href="#content"
        onClick={(event) => {
          // The address belongs to the screens, so the jump is by hand.
          event.preventDefault();
          document.querySelector<HTMLElement>("main h1")?.focus();
        }}
      >
        Pular para o conteúdo
      </a>
      <div
        className="app"
        data-side={side}
        data-desp={open ? "open" : "closed"}
      >
        {phone && page === "more" ? (
          <main className="side" id="content">
            <h1 className="ntitle" tabIndex={-1}>
              Mais
            </h1>
            <Navigation page="" onSearch={() => setSearching(true)} />
          </main>
        ) : phone && page === "dispatcher" ? (
          <main className="desp" id="content">
            <DispatcherPanel />
          </main>
        ) : (
          <>
            {!phone && (
              <nav className="side" id="side" aria-label="Telas">
                <Navigation
                  page={section}
                  onSearch={() => setSearching(true)}
                />
              </nav>
            )}
            <Column
              page={page}
              id={id}
              phone={phone}
              title={title}
              left={
                !phone && (
                  <button
                    type="button"
                    className="ibtn chrome"
                    aria-label="Barra lateral"
                    aria-controls="side"
                    aria-expanded={side === "open"}
                    onClick={() => setSide(side === "open" ? "closed" : "open")}
                  >
                    <Icon name="i-side" />
                  </button>
                )
              }
              right={
                !phone && (
                  <button
                    type="button"
                    className="tbtn"
                    ref={toggle}
                    aria-expanded={open}
                    onClick={() => setChat(open ? "closed" : "open")}
                  >
                    <Icon name="i-chat" />
                    <span>Despachante</span>
                  </button>
                )
              }
            >
              <Content page={page} id={id} />
            </Column>
            {open && (
              <>
                <div className="scrim" onClick={() => setChat("closed")} />
                <aside className="desp" aria-label="Despachante">
                  <DispatcherPanel
                    onClose={() => {
                      setChat("closed");
                      toggle.current?.focus();
                    }}
                  />
                </aside>
              </>
            )}
          </>
        )}
      </div>
      {phone && <BottomBar page={section} />}
      <Toast />
      {searching && <SearchSheet onClose={() => setSearching(false)} />}
    </>
  );
}
