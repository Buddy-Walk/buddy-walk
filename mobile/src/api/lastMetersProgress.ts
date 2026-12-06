import {
  LAST_METERS_PROGRESS_CONTENT_TYPE, isLastMetersModule, type LastMetersProgressEvent,
} from '../utils/lastMetersProgress';

type FetchProgress = (url: string, init: RequestInit) => Promise<Pick<Response, 'headers' | 'body' | 'json' | 'status'>>;

function responseBody(status: number, body: unknown): Record<string, unknown> {
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (status >= 200 && status < 300) return fields;
  throw new Error(typeof fields.error === 'string' && fields.error.trim()
    ? fields.error
    : `Request failed with status code ${status}`);
}

const CONNECTION_ENDED = 'The Last Meters connection ended before a result. Please try again.';

/** A line that can't be read was cut off. Report that instead of reading out the JSON error. */
function parseLine(line: string) {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error(CONNECTION_ENDED);
  }
}

async function readProgress(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onProgress: (event: LastMetersProgressEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error('Last Meters request was cancelled.');
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      if (done) lines.push(pending);
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = parseLine(line);
        if (event?.type === 'module_started' && isLastMetersModule(event.module)) {
          onProgress({ type: 'module_started', module: event.module });
        } else if (event?.type === 'result' && Number.isInteger(event.status) &&
          event.status >= 200 && event.status <= 599 && event.body &&
          typeof event.body === 'object' && !Array.isArray(event.body)) {
          return responseBody(event.status, event.body);
        }
      }
      if (done) throw new Error(CONNECTION_ENDED);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** These match the JSON request's retry rules in retry.ts. */
const RETRY_DELAY_MS = 2_000;
const isRetryable = (status: number) => status === 408 || status === 429 || (status >= 502 && status <= 504);

function waitToRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, RETRY_DELAY_MS);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('Last Meters request was cancelled.'));
    }, { once: true });
  });
}

/**
 * Request and consume one response. A JSON fallback comes from the same POST.
 * A failed connection or gateway error is retried once, but never after the stream starts.
 */
export async function requestLastMetersProgress(
  fetcher: FetchProgress,
  url: string,
  data: object,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  onProgress: (event: LastMetersProgressEvent) => void,
) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const send = () => fetcher(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: LAST_METERS_PROGRESS_CONTENT_TYPE + ', application/json',
    },
    signal: controller.signal,
    body: JSON.stringify(data),
  });
  try {
    if (signal?.aborted) throw new Error('Last Meters request was cancelled.');
    let response = await send().catch(error => {
      if (controller.signal.aborted) throw error;
      return undefined;
    });
    if (!response || isRetryable(response.status)) {
      await waitToRetry(controller.signal);
      response = await send();
    }
    const contentType = response.headers.get('content-type')?.split(';')[0].trim();
    if (contentType === LAST_METERS_PROGRESS_CONTENT_TYPE && response.body) {
      return await readProgress(response.body, controller.signal, onProgress);
    }
    // Legacy services and the upstream text proxy still send their usual JSON.
    const body = await response.json().catch(() => undefined);
    if (!body && response.status >= 200 && response.status < 300) {
      throw new Error('The Last Meters response could not be read. Please try again.');
    }
    return responseBody(response.status, body);
  } catch (error) {
    if (timedOut) throw Object.assign(new Error('Last Meters timed out.'), { code: 'ECONNABORTED' });
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}
