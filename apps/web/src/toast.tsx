import { useEffect, useState } from "react";

interface Notice {
  text: string;
  link?: { href: string; label: string } | null;
}
const SAID = "factory-say";

/** Tells what just happened, on screen and to a screen reader. */
export const say = (text: string, link?: Notice["link"]) =>
  dispatchEvent(new CustomEvent<Notice>(SAID, { detail: { text, link } }));

export function Toast() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = (event: Event) => {
      setNotice((event as CustomEvent<Notice>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setNotice(null), 9000);
    };
    addEventListener(SAID, show);
    return () => {
      removeEventListener(SAID, show);
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="toast" role="status">
      {notice && (
        <p>
          <span>{notice.text}</span>
          {notice.link && (
            <a href={notice.link.href} onClick={() => setNotice(null)}>
              {notice.link.label}
            </a>
          )}
        </p>
      )}
    </div>
  );
}
