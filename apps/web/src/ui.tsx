import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { request, type Resource } from "./api";
import { Chevron, Glyph, type GlyphName, Icon, type IconName } from "./icons";
import {
  capital,
  CERTAINTY,
  type Certainty,
  moment,
  refusal,
  since,
} from "./words";

/** The head of a screen: where it is, its name and its story in sentences. */
export function Page({
  title,
  eyebrow,
  lead,
  question,
  aside,
  children,
}: {
  title: string;
  eyebrow?: ReactNode;
  lead?: ReactNode;
  /** Titles that people wrote are longer and get a smaller letter. */
  question?: boolean;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="page">
      <header className={question ? "lt q" : "lt"}>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <div className="lt-row">
          <h1 tabIndex={-1}>{title}</h1>
          {aside}
        </div>
        {lead && <p className="lead">{lead}</p>}
      </header>
      {children}
    </div>
  );
}

export function Section({
  title,
  aside,
  note,
  children,
}: {
  title: string;
  aside?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <div className="sh">
        <h2 id={id}>{title}</h2>
        {aside && <span className="f15">{aside}</span>}
      </div>
      {children}
      {note && <p className="foot">{note}</p>}
    </section>
  );
}

/** Lines in one card. `lead` says how far the separators are indented. */
export const Group = ({
  lead,
  children,
}: {
  lead?: "tiles" | "glyphs" | "kv";
  children: ReactNode;
}) => <ul className={`group ${lead ?? ""}`}>{children}</ul>;

/** One line: what it is, a sentence about it, and where it leads. */
export function Row({
  mark,
  title,
  text,
  value,
  href,
  action,
  children,
}: {
  mark?: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  value?: ReactNode;
  href?: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li>
      <div className={action ? "row need" : text ? "row top" : "row"}>
        {mark ?? (action ? <span /> : null)}
        <div className="rt">
          {href ? (
            <a className="stretch t" href={href}>
              {title}
            </a>
          ) : (
            <span className="t">{title}</span>
          )}
          {text && <span className="s">{text}</span>}
          {children}
        </div>
        {value !== undefined && <span className="v num">{value}</span>}
        {action && <div className="ra">{action}</div>}
        {href && <Chevron />}
      </div>
    </li>
  );
}

/** A line that opens its details in place. */
export function Fold({
  mark,
  title,
  text,
  value,
  open: initial = false,
  children,
}: {
  mark?: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  value?: ReactNode;
  open?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(initial);
  return (
    <li>
      <button
        type="button"
        className="dbtn"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {mark}
        <span className="rt">
          <span className="t">{title}</span>
          {text && <span className="s">{text}</span>}
        </span>
        {value !== undefined && <span className="v num">{value}</span>}
        <Chevron />
      </button>
      <div className="dd" id={id} hidden={!open}>
        {open && children}
      </div>
    </li>
  );
}

export function Button({
  children,
  tone = "gray",
  big,
  ...rest
}: {
  children: ReactNode;
  tone?: "fill" | "gray" | "plain" | "danger";
  big?: boolean;
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?(): void;
  "aria-label"?: string;
  "aria-expanded"?: boolean;
}) {
  if (big)
    return (
      <button
        type="button"
        className={`btn ${tone === "fill" ? "pri" : `sec ${tone === "danger" ? "bad" : "ink"}`}`}
        {...rest}
      >
        {children}
      </button>
    );
  return (
    <button type="button" className={`pill ${tone}`} {...rest}>
      <span>{children}</span>
    </button>
  );
}

/** The signature of the panel: how sure one can be of what is written. */
export const Mark = ({ sure }: { sure: Certainty }) => (
  <Glyph name={CERTAINTY[sure].glyph} />
);
export const Sure = ({
  is,
  children,
}: {
  is: Certainty;
  children?: ReactNode;
}) => (
  <>
    <b className="cl">{CERTAINTY[is].label}</b>
    {children && <> · {children}</>}
  </>
);

export function Meter({
  label,
  used,
  total,
  text,
}: {
  label: string;
  used: number;
  total: number;
  text: string;
}) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, used / total)) : 0;
  return (
    <div className="meter">
      <span>{label}</span>
      <span className="num sec">{text}</span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuetext={text}
      >
        <i
          className={ratio >= 0.9 ? "full" : undefined}
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
    </div>
  );
}

/** What went wrong, first in our words and then as IntraCode said it. */
export function Problem({
  message,
  reasons = [],
}: {
  message: string;
  reasons?: readonly string[];
}) {
  const known = refusal(message);
  const rest = [...(known ? [message] : []), ...reasons].filter(
    (text, index, all) =>
      text !== (known ?? message) && all.indexOf(text) === index,
  );
  return (
    <div className="notice" role="alert">
      <Glyph name="s-no" />
      <div>
        <p>{capital(known ?? message)}</p>
        {rest.map((text) => (
          <p key={text} className="sec f13">
            {capital(text)}
          </p>
        ))}
      </div>
    </div>
  );
}

export const Note = ({
  glyph = "s-unk",
  children,
}: {
  glyph?: GlyphName;
  children: ReactNode;
}) => (
  <div className="notice">
    <Glyph name={glyph} />
    <div>{children}</div>
  </div>
);

/** Shows what is loading, what failed, or the content with its data. */
export function Loaded<T>({
  resource,
  children,
}: {
  resource: Resource<T>;
  children: (data: T) => ReactNode;
}) {
  const { data, error } = resource;
  return (
    <>
      {error && (
        <Problem
          message={error}
          reasons={
            data === undefined ? [] : ["O que está na tela pode estar antigo."]
          }
        />
      )}
      {data !== undefined
        ? children(data)
        : !error && (
            <p className="none" role="status">
              Carregando…
            </p>
          )}
    </>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="none boxed">{children}</p>
);

const full = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "long",
  timeStyle: "medium",
});
export const Time = ({
  at,
  ago,
}: {
  at: string | null | undefined;
  /** "há 9 h 45 min" in place of "ontem às 22h31". */
  ago?: boolean;
}) =>
  at ? (
    <time dateTime={at} title={full.format(new Date(at))}>
      {ago ? `há ${since(at)}` : moment(at)}
    </time>
  ) : (
    <>—</>
  );

const usd = (digits: number) =>
  new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  });
const [cents, fine] = [usd(2), usd(4)];
/** Small values keep four digits, so that they do not become zero. */
export const money = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "—"
    : (value !== 0 && Math.abs(value) < 0.1 ? fine : cents).format(value);

export const integer = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : value.toLocaleString("pt-BR");

export const short = (id: string) => id.slice(0, 8);

/** A sheet over the page: from below on a phone, centred on a computer. */
export function Sheet({
  title,
  onClose,
  action,
  onSubmit,
  children,
}: {
  title: string;
  onClose(): void;
  /** The button that sends the sheet's form. */
  action?: ReactNode;
  onSubmit?(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement;
    dialog.showModal();
    // A sheet made to type in starts at the field and not at "Cancelar".
    dialog.querySelector<HTMLElement>("[data-first]")?.focus();
    return () => {
      dialog.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  const body = (
    <>
      <div className="sheet-h">
        <button type="button" onClick={onClose}>
          {onSubmit ? "Cancelar" : "Fechar"}
        </button>
        <h2 id={id}>{title}</h2>
        {action ?? <span />}
      </div>
      <div className="sheet-b">{children}</div>
    </>
  );
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === ref.current && onClose()}
    >
      <span className="grab" aria-hidden="true" />
      {onSubmit ? (
        <form
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {body}
        </form>
      ) : (
        body
      )}
    </dialog>
  );
}

type Control = {
  value: string;
  onChange(value: string): void;
  required?: boolean;
  name?: string;
  placeholder?: string;
  autoFocus?: boolean;
};

/** A field with its name above and what it is for below. */
export function Field({
  label,
  hint,
  optional,
  kind = "text",
  options,
  rows = 4,
  secret,
  ...control
}: Control & {
  label: string;
  hint?: ReactNode;
  optional?: boolean;
  kind?: "text" | "long" | "number" | "date" | "select";
  options?: { value: string; label: string }[];
  rows?: number;
  /** Never shown, never remembered by the browser. */
  secret?: boolean;
}) {
  const id = useId();
  const { onChange, ...rest } = control;
  const props = {
    ...rest,
    id,
    "aria-describedby": hint ? `${id}-h` : undefined,
    onChange: (event: { target: { value: string } }) =>
      onChange(event.target.value),
  };
  return (
    <div className="fl">
      <label className="lh" htmlFor={id}>
        {label}
        {optional && <span className="opt-l"> · opcional</span>}
      </label>
      <div className="field">
        {kind === "select" ? (
          <select {...props}>
            {options!.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : kind === "long" ? (
          <textarea rows={rows} {...props} />
        ) : (
          <input
            type={secret ? "password" : kind}
            autoComplete={secret ? "new-password" : "off"}
            spellCheck={secret ? false : undefined}
            {...props}
          />
        )}
      </div>
      {hint && (
        <p className="foot" id={`${id}-h`}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <li>
      <label className="row toggle">
        <span className="rt">
          <span className="t">{label}</span>
          {hint && <span className="s">{hint}</span>}
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
      </label>
    </li>
  );
}

/** One choice among a few, each with its explanation. */
export function Options<T extends string>({
  legend,
  name,
  value,
  onChange,
  options,
}: {
  legend: string;
  name: string;
  value: T;
  onChange(value: NoInfer<T>): void;
  options: readonly { id: NoInfer<T>; label: string; about?: ReactNode }[];
}) {
  return (
    <fieldset>
      <legend className="lh">{legend}</legend>
      <ul className="group">
        {options.map((option) => (
          <li key={option.id}>
            <label className="row opt">
              <input
                className="sr"
                type="radio"
                name={name}
                checked={option.id === value}
                onChange={() => onChange(option.id)}
              />
              <span className="rt">
                <span className="t">{option.label}</span>
                {option.about && <span className="s">{option.about}</span>}
              </span>
              <svg className="i ck" aria-hidden="true">
                <use href="#i-check" />
              </svg>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/** Two to four views of the same thing. */
export function Segments({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: readonly { id: string; label: string }[];
  value: string;
  onSelect(id: string): void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          key={option.id}
          aria-pressed={option.id === value}
          onClick={() => onSelect(option.id)}
        >
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}

/** A small filter that shows its current value. */
export const Pick = ({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  options: { value: string; label: string }[];
}) => (
  <select
    className="pick"
    aria-label={label}
    value={value}
    onChange={(event) => onChange(event.target.value)}
  >
    {options.map((option) => (
      <option key={option.value} value={option.value}>
        {option.label}
      </option>
    ))}
  </select>
);

export const Search = ({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  autoFocus?: boolean;
}) => (
  <label className="search">
    <Icon name="i-search" />
    <input
      type="search"
      aria-label={label}
      placeholder={label}
      autoComplete="off"
      data-first={autoFocus}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  </label>
);

/** Numbers side by side, each one after the words that explain it. */
export const Figures = ({
  items,
}: {
  items: { label: string; value: ReactNode; note?: ReactNode }[];
}) => (
  <dl className="figures">
    {items.map(({ label, value, note }) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd className="num">{value}</dd>
        {note && <dd className="sec f13">{note}</dd>}
      </div>
    ))}
  </dl>
);

export const Table = ({
  label,
  head,
  children,
}: {
  label: string;
  /** A name that starts with "#" belongs to a column of numbers. */
  head: string[];
  children: ReactNode;
}) => (
  <div className="scroll" role="region" aria-label={label} tabIndex={0}>
    <table>
      <thead>
        <tr>
          {head.map((name) => (
            <th
              key={name}
              scope="col"
              className={name.startsWith("#") ? "n" : undefined}
            >
              {name.replace(/^#/, "")}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

/** A menu that opens under its button and closes on its own. */
export function Menu({
  label,
  button,
  className,
  children,
}: {
  label: string;
  button: ReactNode;
  className: string;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const items = () => [
      ...ref.current!.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
    ];
    const trigger = ref.current!.querySelector("button")!;
    (
      items().find((item) => item.ariaChecked === "true") ?? items()[0]
    )?.focus();
    const away = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLElement);
      const next = {
        ArrowDown: (at + 1) % all.length,
        ArrowUp: (at - 1 + all.length) % all.length,
        Home: 0,
        End: all.length - 1,
      }[event.key];
      if (event.key === "Escape" || event.key === "Tab") {
        setOpen(false);
        trigger.focus();
      } else if (next !== undefined) {
        event.preventDefault();
        all[next]?.focus();
      }
    };
    addEventListener("pointerdown", away);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", away);
      removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="menuwrap" ref={ref}>
      <button
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      <div
        className="menu"
        id={id}
        role="menu"
        aria-label={label}
        hidden={!open}
      >
        {open && children(() => setOpen(false))}
      </div>
    </div>
  );
}

/** A picture or video that needs the operator's credential to be read. */
export function PrivateMedia({
  path,
  alt,
  video,
}: {
  path: string;
  alt: string;
  video?: boolean;
}) {
  const [source, setSource] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    let current = true;
    request(path)
      .then((response) => response.blob())
      .then((blob) => {
        if (!current) return;
        url = URL.createObjectURL(blob);
        setSource(url);
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (failed) return <p className="none">Arquivo indisponível</p>;
  if (!source) return <p className="none">Carregando…</p>;
  return video ? (
    <video src={source} controls muted playsInline aria-label={alt} />
  ) : (
    <img src={source} alt={alt} />
  );
}

export const LinkRow = ({
  icon,
  href,
  children,
}: {
  icon?: IconName;
  href: string;
  children: ReactNode;
}) => (
  <li>
    <a className="row" href={href}>
      {icon && <Icon name={icon} />}
      <span className="rt">
        <span className="t">{children}</span>
      </span>
      <Chevron />
    </a>
  </li>
);
