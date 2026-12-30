import type OpenAI from "openai";
import type { LastMetersTrial } from "./lastMetersTrial";
import { getOpenAIClient } from "./openAIClient";

const VISION_MODEL = "gpt-4o";
/** Twice the slowest answer in tests. After this the run goes on without the answer. */
const TIMEOUT_MS = 12_000;

type PictureQuestion = OpenAI.Chat.ChatCompletionCreateParamsNonStreaming;

/** A JSON schema for an object with exactly these fields. */
export const objectOf = (properties: Record<string, unknown>) =>
  ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });

/** One question about pictures that has to be answered with exactly these fields. */
export function pictureQuestion(
  name: string, prompt: string, content: OpenAI.Chat.ChatCompletionContentPart[], fields: Record<string, unknown>, maxTokens: number,
): PictureQuestion {
  return {
    model: VISION_MODEL,
    messages: [{ role: "system", content: prompt }, { role: "user", content }],
    response_format: { type: "json_schema", json_schema: { name, strict: true, schema: objectOf(fields) } },
    temperature: 0,
    max_tokens: maxTokens,
  };
}

/** The words of a question, without its pictures and their labels. */
function wordsOf({ messages }: PictureQuestion): string {
  return messages.flatMap(({ content }) => (typeof content === "string" ? [content]
    : (content ?? []).flatMap(part => (part.type === "text" && !part.text.startsWith("---") ? [part.text] : [])))).join("\n\n");
}

/**
 * Asks one question about pictures and logs it as a step. `read` returns
 * undefined when the reply does not show the destination. A question that fails
 * returns undefined too, and the run goes on without it.
 */
export async function askAboutPictures<T>(
  trial: Pick<LastMetersTrial, "step">,
  /** The step's name, and for Street View the camera and a link to what it showed. */
  { name, panoId, link }: { name: string; panoId?: string; link?: string },
  makeQuestion: () => Promise<PictureQuestion>,
  read: (reply: string) => T | undefined,
  /** For Street View: which way its camera looks at what the reply points to. The Team console opens it there. */
  headingOf?: (answer: T) => number,
): Promise<T | undefined> {
  const startedAt = Date.now();
  let prompt = link ? `Pictures: ${link}` : "";
  let response = "";
  let tokenCount: number | undefined;
  let answer: T | undefined;
  let error: string | undefined;
  try {
    const question = await makeQuestion();
    prompt = [wordsOf(question), prompt].filter(Boolean).join("\n\n");
    const completion = await getOpenAIClient().chat.completions.create(question, { timeout: TIMEOUT_MS, maxRetries: 0 });
    response = completion.choices[0]?.message.content ?? "";
    tokenCount = completion.usage?.total_tokens;
    answer = read(response);
    if (answer === undefined) error = "Nothing in the pictures identifies the destination.";
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "The question about the pictures failed.";
  }
  trial.step({
    name, prompt, response, model: VISION_MODEL, success: answer !== undefined, error, tokenCount, durationMs: Date.now() - startedAt,
    ...(panoId && { panoId }),
    ...(answer !== undefined && headingOf && { parsedHeading: headingOf(answer) }),
  });
  return answer;
}
