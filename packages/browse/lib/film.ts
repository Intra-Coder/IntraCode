import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Session } from "./session";

const FRAME_MS = 900;
const SIZE = { width: 960, height: 620 };

/**
 * Turns the pictures of a journey into a video. Recording the screen would
 * keep secrets that the pictures already cover.
 */
export async function film(
  session: Session,
  directory: string,
  frames: readonly { file: string; caption: string }[],
): Promise<void> {
  const { context, page } = await session.newPage();
  try {
    page.setDefaultTimeout(frames.length * FRAME_MS + 20_000);
    const video = await page.evaluate(
      async ({ frames, FRAME_MS, SIZE }) => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas, SIZE);
        const paint = canvas.getContext("2d")!;
        const images = await Promise.all(
          frames.map(async ({ data }) => {
            const image = new Image();
            image.src = data;
            await image.decode();
            return image;
          }),
        );
        const recorder = new MediaRecorder(canvas.captureStream(10), {
          mimeType: "video/webm",
        });
        const chunks: Blob[] = [];
        recorder.ondataavailable = ({ data }) => chunks.push(data);
        const stopped = new Promise((resolve) => (recorder.onstop = resolve));
        recorder.start();
        for (const [index, image] of images.entries()) {
          const until = performance.now() + FRAME_MS;
          const room = SIZE.height - 40;
          const scale = Math.min(SIZE.width / image.width, room / image.height);
          // Repainting keeps the stream alive while the picture is still.
          while (performance.now() < until) {
            paint.fillStyle = "#111";
            paint.fillRect(0, 0, SIZE.width, SIZE.height);
            paint.drawImage(
              image,
              (SIZE.width - image.width * scale) / 2,
              0,
              image.width * scale,
              image.height * scale,
            );
            paint.fillStyle = "#fff";
            paint.font = "16px sans-serif";
            paint.fillText(
              frames[index]!.caption,
              12,
              SIZE.height - 14,
              SIZE.width - 24,
            );
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        recorder.stop();
        await stopped;
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        let text = "";
        for (let at = 0; at < bytes.length; at += 32_768)
          text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
        return btoa(text);
      },
      {
        FRAME_MS,
        SIZE,
        frames: frames.map(({ file, caption }) => ({
          caption: session.clean(caption),
          data: `data:image/png;base64,${readFileSync(path.join(directory, file)).toString("base64")}`,
        })),
      },
    );
    writeFileSync(
      path.join(directory, "jornada.webm"),
      Buffer.from(video, "base64"),
      { mode: 0o600 },
    );
  } finally {
    await context.close();
  }
}
