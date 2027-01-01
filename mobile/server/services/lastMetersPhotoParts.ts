import type OpenAI from "openai";
import sharp from "sharp";

// The model cannot measure angles in a picture. So it gets the user's photo
// whole and in overlapping parts, and the parts something is in give its side.

const PHOTO_PARTS = 5;
/** How wide the app's photos are, measured on photos from past Trials. */
export const PHOTO_VIEW_DEGREES = 65;
/** Each part is a third of the photo wide and half of it lies in the next, so a door cut by one part's edge is whole in another. */
export const PARTS = Array.from({ length: PHOTO_PARTS }, (_, i) => `part_${i + 1}`);

/** The whole photo, then its parts from left to right, as data URLs. */
export async function cutPhoto(image: string): Promise<string[]> {
  const { data, info } = await sharp(Buffer.from(image.slice(image.indexOf(",") + 1), "base64"))
    .rotate().flatten({ background: "#000" }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const cut = async (from: number, to: number, box: { width: number; height: number }) => {
    const left = Math.round(from * info.width);
    const jpeg = await sharp(data, { raw })
      .extract({ left, top: 0, width: Math.round(to * info.width) - left, height: info.height })
      .resize({ ...box, fit: "inside" }).jpeg({ quality: 90 }).toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  };
  return Promise.all([
    cut(0, 1, { width: 1024, height: 768 }),
    ...PARTS.map((_, i) => cut(i / (PHOTO_PARTS + 1), (i + 2) / (PHOTO_PARTS + 1), { width: 512, height: 1024 })),
  ]);
}

/** What cutPhoto returns, as the model gets it. */
export function photoContent(images: readonly string[]): OpenAI.Chat.ChatCompletionContentPart[] {
  return images.flatMap((url, i): OpenAI.Chat.ChatCompletionContentPart[] => [
    { type: "text", text: i === 0 ? "--- WHOLE PHOTO ---" : `--- PART ${i} ---` },
    { type: "image_url", image_url: { url, detail: "high" } },
  ]);
}

/** Degrees right of the photo's middle for the longest row of neighbouring parts, or null when two are equally long. */
export function degreesOfParts(parts: readonly number[]): number | null {
  const runs: number[][] = [];
  for (const part of [...new Set(parts)].sort((a, b) => a - b)) {
    if (runs.at(-1)?.at(-1) === part - 1) runs.at(-1)!.push(part);
    else runs.push([part]);
  }
  const longest = runs.filter(run => run.length === Math.max(...runs.map(other => other.length)));
  if (longest.length !== 1) return null;
  const across = longest[0].reduce((sum, part) => sum + part, 0) / longest[0].length / (PHOTO_PARTS + 1);
  const halfView = (PHOTO_VIEW_DEGREES * Math.PI) / 360;
  return Math.round((Math.atan((across - 0.5) * 2 * Math.tan(halfView)) * 180) / Math.PI);
}
