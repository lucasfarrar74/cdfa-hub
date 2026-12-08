/** Default ceiling on a single image decode, in milliseconds. */
export const DEFAULT_DECODE_TIMEOUT_MS = 15000;

/**
 * Decode an image, failing loudly instead of hanging.
 *
 * The branded PDF export used to await `img.onload` in three places with no
 * `onerror` handler and no timeout. One asset that failed to decode left the
 * export running forever: no PDF, no error, no feedback, just a button that
 * appeared to do nothing. On the morning of an event that is the worst
 * failure mode available — the operator cannot tell a slow export from a
 * broken one, so they wait, then click again.
 *
 * Both failure paths name the asset and say which kind of failure it was,
 * because the remedies differ: a decode error means the file is wrong or
 * missing, a timeout means it never arrived.
 *
 * @param label Human-readable name of the asset, used in the error message.
 */
export function decodeImage(
  src: string,
  label: string,
  timeoutMs: number = DEFAULT_DECODE_TIMEOUT_MS,
): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // Abandon the in-flight request so a stalled decode cannot keep the
      // connection or the decoder busy behind us.
      img.src = '';
      reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s loading ${label}`));
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    // Handlers before src: a cached image can fire onload synchronously on
    // assignment, and assigning first would miss it and then sit until the
    // timeout.
    img.onload = () => finish(() => resolve(img));
    img.onerror = () => finish(() => reject(new Error(`Could not load ${label}`)));
    img.src = src;
  });
}
