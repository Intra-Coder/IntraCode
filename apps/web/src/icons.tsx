/** The drawings of the panel, once in the page and used by name. */
const SYMBOLS = {
  "i-house": {
    box: "0 0 24 24",
    art: (
      <>
        <path
          className="fillable"
          d="M4 11 12 4.2 20 11v7.6a1.6 1.6 0 0 1-1.6 1.6h-3.5v-5.6H9.1v5.6H5.6A1.6 1.6 0 0 1 4 18.6z"
        />
      </>
    ),
  },
  "i-tray": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M3.8 13.6 6 6.4A1.9 1.9 0 0 1 7.8 5h8.4A1.9 1.9 0 0 1 18 6.4l2.2 7.2v3.6a2 2 0 0 1-2 2H5.8a2 2 0 0 1-2-2z" />
        <path d="M3.8 13.6h4.6a3.6 3.6 0 0 0 7.2 0h4.6" />
      </>
    ),
  },
  "i-decide": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="12" r="8.6" />
        <path d="M8.2 12.3l2.7 2.7 5-5.6" />
      </>
    ),
  },
  "i-cost": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="12" r="8.6" />
        <path d="M14.7 9.6c-.4-1-1.4-1.6-2.7-1.6-1.5 0-2.6.8-2.6 2s1 1.7 2.6 2 2.7.8 2.7 2.1-1.2 2-2.7 2c-1.3 0-2.4-.6-2.8-1.7M12 6.4v11.2" />
      </>
    ),
  },
  "i-desk": {
    box: "0 0 24 24",
    art: (
      <>
        <rect x="3.4" y="4.8" width="17.2" height="11.6" rx="2" />
        <path d="M8.8 20h6.4M12 16.4V20" />
      </>
    ),
  },
  "i-search": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="10.6" cy="10.6" r="6.2" />
        <path d="M15.2 15.2l4.9 4.9" />
      </>
    ),
  },
  "i-more": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="12" r="8.6" />
        <circle cx="8.1" cy="12" r="1.1" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" />
        <circle cx="15.9" cy="12" r="1.1" fill="currentColor" stroke="none" />
      </>
    ),
  },
  "i-merge": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M7 4.4v3.1c0 2.1 1.2 3.3 2.6 4.5 1.5 1.2 2.4 2.1 2.4 4v3.4M17 4.4v3.1c0 2.1-1.2 3.3-2.6 4.5M8.9 16.6l3.1 3.1 3.1-3.1" />
      </>
    ),
  },
  "i-ask": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M4.6 6.6A2.6 2.6 0 0 1 7.2 4h9.6a2.6 2.6 0 0 1 2.6 2.6v6.8a2.6 2.6 0 0 1-2.6 2.6H12l-4.2 3.6V16h-.6a2.6 2.6 0 0 1-2.6-2.6z" />
        <path d="M10.2 8.4a1.9 1.9 0 0 1 3.7.6c0 1.3-1.9 1.5-1.9 2.8" />
        <circle cx="12" cy="13.6" r=".6" fill="currentColor" />
      </>
    ),
  },
  "i-check": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M5 12.6l4.6 4.6L19 6.8" />
      </>
    ),
  },
  "i-clock": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="12" r="8.6" />
        <path d="M12 7.2V12l3.2 2" />
      </>
    ),
  },
  "i-box": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M3.8 7.8 12 3.6l8.2 4.2v8.4L12 20.4l-8.2-4.2z" />
        <path d="M3.8 7.8 12 12l8.2-4.2M12 12v8.4" />
      </>
    ),
  },
  "i-map": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="6" cy="12" r="2.4" />
        <circle cx="18" cy="6.4" r="2.4" />
        <circle cx="18" cy="17.6" r="2.4" />
        <path d="M8.2 11l7.6-3.6M8.2 13l7.6 3.6" />
      </>
    ),
  },
  "i-tests": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M4 6.6l1.8 1.8L9 5M4 12.6l1.8 1.8L9 11M12.4 7h7.6M12.4 13h7.6M4.6 18.6h.1M12.4 19h7.6" />
      </>
    ),
  },
  "i-eye": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M2.6 12S6 5.6 12 5.6 21.4 12 21.4 12 18 18.4 12 18.4 2.6 12 2.6 12z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
  },
  "i-list": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M9 6.6h11M9 12h11M9 17.4h11M4.4 6.6h.1M4.4 12h.1M4.4 17.4h.1" />
      </>
    ),
  },
  "i-plus": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M12 5v14M5 12h14" />
      </>
    ),
  },
  "i-folder": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M3.4 7.4a2 2 0 0 1 2-2h3.8l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2z" />
      </>
    ),
  },
  "i-key": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="8" cy="15.6" r="3.8" />
        <path d="M10.8 12.8 19.6 4M15.4 8.2l2.6 2.6" />
      </>
    ),
  },
  "i-rules": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M4 8h8.6M17.4 8H20M4 16h2.6M11.4 16H20" />
        <circle cx="15" cy="8" r="2.4" />
        <circle cx="9" cy="16" r="2.4" />
      </>
    ),
  },
  "i-bag": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M5.6 8.4h12.8l-.9 10.2a1.6 1.6 0 0 1-1.6 1.4H8.1a1.6 1.6 0 0 1-1.6-1.4zM9 8.4V7.2a3 3 0 0 1 6 0v1.2" />
      </>
    ),
  },
  "i-pen": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M4.6 19.4l.9-4L15.9 5a1.8 1.8 0 0 1 2.6 0l.5.5a1.8 1.8 0 0 1 0 2.6L8.6 18.5z" />
      </>
    ),
  },
  "s-ok": {
    box: "0 0 22 22",
    art: (
      <>
        <circle cx="11" cy="11" r="10" fill="var(--green)" />
        <path
          d="M6.4 11.4l3.1 3.1 6.1-6.6"
          fill="none"
          stroke="#fff"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    ),
  },
  "s-claim": {
    box: "0 0 22 22",
    art: (
      <>
        <path
          d="M3 5.6A2.6 2.6 0 0 1 5.6 3h10.8A2.6 2.6 0 0 1 19 5.6v7.2a2.6 2.6 0 0 1-2.6 2.6H11l-4.2 3.6v-3.6H5.6A2.6 2.6 0 0 1 3 12.8z"
          fill="none"
          stroke="var(--orange)"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M7.4 10.8V9.2c0-1.3.8-2.1 2-2.3M12 10.8V9.2c0-1.3.8-2.1 2-2.3"
          fill="none"
          stroke="var(--orange)"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <circle cx="8.3" cy="10.9" r="1.25" fill="var(--orange)" />
        <circle cx="12.9" cy="10.9" r="1.25" fill="var(--orange)" />
      </>
    ),
  },
  "s-unk": {
    box: "0 0 22 22",
    art: (
      <>
        <circle
          cx="11"
          cy="11"
          r="9.1"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.8"
          strokeDasharray="2.6 2.17"
        />
        <path
          d="M8.6 8.7a2.5 2.5 0 0 1 4.9.800c0 1.7-2.5 1.9-2.5 3.6"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <circle cx="11" cy="15.7" r="1.05" fill="var(--gray)" />
      </>
    ),
  },
  "s-wait": {
    box: "0 0 22 22",
    art: (
      <>
        <circle cx="11" cy="11" r="10" fill="var(--tint-glyph)" />
        <path
          d="M8.6 7.4v7.2M13.4 7.4v7.2"
          stroke="#fff"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </>
    ),
  },
  "s-todo": {
    box: "0 0 22 22",
    art: (
      <>
        <circle
          cx="11"
          cy="11"
          r="9.1"
          fill="none"
          stroke="var(--label3)"
          strokeWidth="1.8"
        />
      </>
    ),
  },
  "s-on": {
    box: "0 0 22 22",
    art: (
      <>
        <circle cx="11" cy="11" r="5.5" fill="var(--green)" />
      </>
    ),
  },
  "s-run": {
    box: "0 0 22 22",
    art: (
      <>
        <circle
          cx="11"
          cy="11"
          r="8.6"
          fill="none"
          stroke="var(--ring)"
          strokeWidth="2.6"
        />
        <path
          d="M11 2.4a8.6 8.6 0 0 1 8.6 8.6"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </>
    ),
  },
  "c-r": {
    box: "0 0 8 14",
    art: (
      <>
        <path d="M1.5 1.5 6.5 7l-5 5.5" />
      </>
    ),
  },
  "i-side": {
    box: "0 0 24 24",
    art: (
      <>
        <rect x="3.4" y="5" width="17.2" height="14" rx="2.8" />
        <path d="M9.3 5v14M5.8 8.4h1.2M5.8 11h1.2" />
      </>
    ),
  },
  "i-chat": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M4.4 6.8A2.8 2.8 0 0 1 7.2 4h9.6a2.8 2.8 0 0 1 2.8 2.8v6.6a2.8 2.8 0 0 1-2.8 2.8h-4.6l-4.4 3.7v-3.7h-.6a2.8 2.8 0 0 1-2.8-2.8z" />
        <path d="M8.5 10.1h6.8M12.9 7.6l2.5 2.5-2.5 2.5" />
      </>
    ),
  },
  "i-compose": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M11.2 5.2H7.4A2.6 2.6 0 0 0 4.8 7.8v8.8a2.6 2.6 0 0 0 2.6 2.6h8.8a2.6 2.6 0 0 0 2.6-2.6v-3.8" />
        <path d="M10.2 13.8l.5-2.7 7.4-7.4a1.55 1.55 0 0 1 2.2 2.2l-7.4 7.4z" />
      </>
    ),
  },
  "i-x": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M6.6 6.6l10.8 10.8M17.4 6.6 6.6 17.4" />
      </>
    ),
  },
  "i-up": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M12 18.8V5.6M6.4 11.2 12 5.6l5.6 5.6" />
      </>
    ),
  },
  "i-qa": {
    box: "0 0 24 24",
    art: (
      <>
        <rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.4" />
        <path d="M3.4 8.8h17.2M8.5 14.2l2.4 2.4 4.6-5" />
      </>
    ),
  },
  "i-plug": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M9 3.6v4M15 3.6v4M6.6 7.6h10.8v3.4a5.4 5.4 0 0 1-10.8 0zM12 16.4v4" />
      </>
    ),
  },
  "i-undo": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M8.6 5.4 4.8 9.2l3.8 3.8" />
        <path d="M4.8 9.2h9a5.1 5.1 0 0 1 0 10.2H9.6" />
      </>
    ),
  },
  "i-back": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M12 7.2V12l3.2 2" />
        <path d="M4.6 9.4A8.2 8.2 0 1 1 3.8 12" />
        <path d="M4.2 5.2v4.4h4.4" />
      </>
    ),
  },
  "s-no": {
    box: "0 0 22 22",
    art: (
      <>
        <circle cx="11" cy="11" r="10" fill="var(--refuse)" />
        <path
          d="M6.3 11h9.4"
          stroke="#fff"
          strokeWidth="2.3"
          strokeLinecap="round"
        />
      </>
    ),
  },
  "s-fork": {
    box: "0 0 22 22",
    art: (
      <>
        <path
          d="M2.4 11.4h4.4l4.4 5h7"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M2.4 11.4h4.4l4.4-5.6h7.4M15.8 2.8l3 3-3 3"
          fill="none"
          stroke="var(--label)"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    ),
  },
  "s-kept": {
    box: "0 0 22 22",
    art: (
      <>
        <circle
          cx="11"
          cy="11"
          r="9.1"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.8"
        />
        <path
          d="M6.9 11.3l2.8 2.8 5.4-5.8"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    ),
  },
  "s-edit": {
    box: "0 0 22 22",
    art: (
      <>
        <circle
          cx="11"
          cy="11"
          r="9.1"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.8"
        />
        <path
          d="M7.3 14.7l.5-2.4 5-5a1.2 1.2 0 0 1 1.7 0l.2.2a1.2 1.2 0 0 1 0 1.7l-5 5z"
          fill="none"
          stroke="var(--gray)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </>
    ),
  },
  "i-vars": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M8.4 5.2c-2.6 0-2.6 1.4-2.6 3s0 3.8-2.2 3.8c2.2 0 2.2 2.2 2.2 3.8s0 3 2.6 3M15.6 5.2c2.6 0 2.6 1.4 2.6 3s0 3.8 2.2 3.8c-2.2 0-2.2 2.2-2.2 3.8s0 3-2.6 3M10 9.8l4 4.4M14 9.8l-4 4.4" />
      </>
    ),
  },
  "i-user": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="8.2" r="3.8" />
        <path d="M4.8 19.8c.8-3.6 3.6-5.4 7.2-5.4s6.4 1.8 7.2 5.4" />
      </>
    ),
  },
  "i-gear": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 3.6v2.6M12 17.8v2.6M20.4 12h-2.6M6.2 12H3.6M17.9 6.1l-1.8 1.8M7.9 16.1l-1.8 1.8M17.9 17.9l-1.8-1.8M7.9 7.9 6.1 6.1" />
      </>
    ),
  },
  "i-theme": {
    box: "0 0 24 24",
    art: (
      <>
        <circle cx="12" cy="12" r="8.6" />
        <path fill="currentColor" d="M12 3.4a8.6 8.6 0 0 1 0 17.2z" />
      </>
    ),
  },
  "i-link": {
    box: "0 0 24 24",
    art: (
      <>
        <path d="M9.5 14.5l5-5M10.8 7.2l1.6-1.6a4 4 0 0 1 5.9 5.9l-1.7 1.7M13.2 16.8l-1.6 1.6a4 4 0 0 1-5.9-5.9l1.7-1.7" />
      </>
    ),
  },
} as const;

type Name = keyof typeof SYMBOLS;
export type IconName = Extract<Name, `i-${string}`>;
export type GlyphName = Extract<Name, `s-${string}`>;

export const IconSheet = () => (
  <svg width="0" height="0" className="sheet" aria-hidden="true">
    {Object.entries(SYMBOLS).map(([id, { box, art }]) => (
      <symbol key={id} id={id} viewBox={box}>
        {art}
      </symbol>
    ))}
  </svg>
);

export const Icon = ({ name }: { name: IconName }) => (
  <svg className="i" aria-hidden="true">
    <use href={`#${name}`} />
  </svg>
);

/** A state. Without a label, the text beside it already says the same. */
export const Glyph = ({ name, label }: { name: GlyphName; label?: string }) =>
  label ? (
    <svg className="g" role="img" aria-label={label}>
      <use href={`#${name}`} />
    </svg>
  ) : (
    <svg className="g" aria-hidden="true">
      <use href={`#${name}`} />
    </svg>
  );

export const Chevron = () => (
  <svg className="chev" aria-hidden="true">
    <use href="#c-r" />
  </svg>
);

/** The coloured square that opens a line of a list. */
export const Tile = ({
  icon,
  tone = "",
}: {
  icon: IconName;
  tone?: string;
}) => (
  <i className={`tile ${tone}`} aria-hidden="true">
    <Icon name={icon} />
  </i>
);
