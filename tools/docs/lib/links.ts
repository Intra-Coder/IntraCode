import * as path from "node:path";

export interface LinkTargetResolution {
  destination: string;
  isExternal: boolean;
  /** Decoded path part (without query or fragment). */
  pathPart: string;
  /** Decoded non-empty fragment, or null. */
  fragment: string | null;
  /** Raw fragment before URL decoding, or null. */
  rawFragment: string | null;
  targetAbs: string | null;
  /** POSIX path relative to the repo root when inside the repo. */
  targetRel: string | null;
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function isExternalDestination(destination: string): boolean {
  const trimmed = destination.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("//")) return true;
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed);
}

export function resolveLinkDestination(
  repoRoot: string,
  sourceRelPath: string,
  destination: string,
): LinkTargetResolution {
  const raw = destination.trim();
  if (isExternalDestination(raw)) {
    return {
      destination: raw,
      isExternal: true,
      pathPart: "",
      fragment: null,
      rawFragment: null,
      targetAbs: null,
      targetRel: null,
    };
  }
  const hashIndex = raw.indexOf("#");
  const beforeHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const rawFragment = hashIndex >= 0 ? raw.slice(hashIndex + 1) : null;
  const queryIndex = beforeHash.indexOf("?");
  const rawPath =
    queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const pathPart = decodePart(rawPath);
  const fragment =
    rawFragment != null && rawFragment.length > 0
      ? decodePart(rawFragment)
      : null;
  let targetAbs: string;
  if (!pathPart) {
    targetAbs = path.resolve(repoRoot, sourceRelPath);
  } else if (pathPart.startsWith("/")) {
    targetAbs = path.resolve(repoRoot, pathPart.replace(/^\/+/, ""));
  } else {
    targetAbs = path.resolve(
      repoRoot,
      path.dirname(sourceRelPath),
      pathPart,
    );
  }
  const targetRel = path
    .relative(repoRoot, targetAbs)
    .split(path.sep)
    .join("/");
  return {
    destination: raw,
    isExternal: false,
    pathPart,
    fragment,
    rawFragment:
      rawFragment != null && rawFragment.length > 0 ? rawFragment : null,
    targetAbs,
    targetRel: targetRel.startsWith("..") ? null : targetRel,
  };
}
