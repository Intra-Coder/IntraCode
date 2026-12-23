import { readFileSync, writeFileSync } from "node:fs";
import {
  APPROVED_REFERENCE_SOURCE_KINDS,
  type ApprovedReferenceSourceKind,
  createApprovedReferenceMetadata,
  formatApprovedReferenceLine,
} from "@software-factory/core";
import { access, request } from "../client";
import {
  type CommandCall,
  optionalNumberFlag,
  parseViewportFlag,
  stringFlag,
} from "../flags";
import { formatApprovedReferencesLines } from "../format-status";
import type { ApprovedReferenceView } from "../views";

export async function handleReferenceCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  if (
    command === "references" ||
    (command === "reference" && action === "list")
  ) {
    const projectId = stringFlag(flags, "project");
    if (!projectId) throw new Error("references requires --project");
    const params = new URLSearchParams();
    const scenario = stringFlag(flags, "scenario");
    if (scenario !== undefined) params.set("scenario", scenario);
    const device = stringFlag(flags, "device");
    if (device !== undefined) params.set("device", device);
    const viewport = stringFlag(flags, "viewport");
    if (viewport !== undefined) {
      const parsed = parseViewportFlag(viewport);
      params.set("viewportWidth", String(parsed.width));
      params.set("viewportHeight", String(parsed.height));
    }
    const query = params.toString();
    const list = await request<ApprovedReferenceView[]>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/references${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(list, null, 2));
    } else {
      for (const line of formatApprovedReferencesLines(list)) console.log(line);
    }
    return 0;
  }

  if (command === "reference" && action === "add") {
    const projectId = stringFlag(flags, "project");
    const scenario = stringFlag(flags, "scenario");
    const source = stringFlag(flags, "source");
    const deviceName = stringFlag(flags, "device");
    const viewportRaw = stringFlag(flags, "viewport");
    const filePath = stringFlag(flags, "file");
    if (
      !projectId ||
      !scenario ||
      !source ||
      !deviceName ||
      !viewportRaw ||
      !filePath
    ) {
      throw new Error(
        "reference add requires --project, --scenario, --source, --device, --viewport and --file",
      );
    }
    const sourceKindRaw = stringFlag(flags, "source-kind") ?? "prototype";
    if (
      !(APPROVED_REFERENCE_SOURCE_KINDS as readonly string[]).includes(
        sourceKindRaw,
      )
    ) {
      throw new Error(
        `--source-kind must be one of ${APPROVED_REFERENCE_SOURCE_KINDS.join(", ")}`,
      );
    }
    const viewport = parseViewportFlag(viewportRaw);
    const pixelRatio = optionalNumberFlag(flags, "pixel-ratio");
    const bytes = readFileSync(filePath);
    const metadata = createApprovedReferenceMetadata({
      bytes,
      projectId,
      scenario,
      source,
      sourceKind: sourceKindRaw as ApprovedReferenceSourceKind,
      device: {
        name: deviceName,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        ...(pixelRatio !== undefined ? { pixelRatio } : {}),
      },
    });
    if (flags.has("checksum")) {
      const checksum = stringFlag(flags, "checksum");
      if (checksum === undefined)
        throw new Error("--checksum requires a value");
      metadata.checksum = checksum.trim();
    }
    if (flags.has("width")) {
      const widthRaw = stringFlag(flags, "width");
      if (widthRaw === undefined) throw new Error("--width requires a value");
      metadata.width = Number(widthRaw);
    }
    if (flags.has("height")) {
      const heightRaw = stringFlag(flags, "height");
      if (heightRaw === undefined)
        throw new Error("--height requires a value");
      metadata.height = Number(heightRaw);
    }
    if (flags.has("format")) {
      const formatRaw = stringFlag(flags, "format");
      if (formatRaw === undefined)
        throw new Error("--format requires a value");
      metadata.format = formatRaw.trim() as typeof metadata.format;
    }
    const record = await request<ApprovedReferenceView>(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/references`,
      { metadata, contentBase64: bytes.toString("base64") },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(record, null, 2));
    } else {
      console.log(`${record.id} ${formatApprovedReferenceLine(record)}`);
    }
    return 0;
  }

  if (command === "reference" && action === "show") {
    const referenceId = explicitId ?? stringFlag(flags, "id");
    const projectId = stringFlag(flags, "project");
    if (!referenceId)
      throw new Error("reference show requires REFERENCE_ID");
    if (!projectId) throw new Error("reference show requires --project");
    const record = await request<ApprovedReferenceView>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(referenceId)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(record, null, 2));
    } else {
      console.log(`${record.id} ${formatApprovedReferenceLine(record)}`);
    }
    return 0;
  }

  if (command === "reference" && action === "original") {
    const referenceId = explicitId ?? stringFlag(flags, "id");
    const projectId = stringFlag(flags, "project");
    const output = stringFlag(flags, "output");
    if (!referenceId)
      throw new Error("reference original requires REFERENCE_ID");
    if (!projectId) throw new Error("reference original requires --project");
    if (!output) throw new Error("reference original requires --output");
    const pathname = `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(referenceId)}/original`;
    const response = await access.fetch(pathname);
    if (!response.ok) {
      let detail = "";
      try {
        const data = (await response.json()) as { error?: string };
        if (data.error) detail = `: ${data.error}`;
      } catch {
        // Non-JSON error response.
      }
      throw new Error(
        `GET ${pathname} failed (${response.status})${detail}`,
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(output, bytes);
    const checksum = response.headers.get("x-content-sha256") ?? "";
    if (flags.has("json")) {
      const record = await request<ApprovedReferenceView>(
        "GET",
        `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(referenceId)}`,
      );
      console.log(
        JSON.stringify(
          {
            ...record,
            output,
            recoveredBytes: bytes.byteLength,
            recoveredChecksum: checksum,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `original ${referenceId} -> ${output} (${bytes.byteLength} B · sha256 ${checksum})`,
      );
    }
    return 0;
  }

  return null;
}
