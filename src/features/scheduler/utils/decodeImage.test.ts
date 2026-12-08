import { describe, it, expect, afterEach, vi } from 'vitest';
import { decodeImage } from './decodeImage';

/**
 * Minimal stand-in for the browser's Image. Tests drive it by calling
 * `succeed()` or `fail()`, or by letting the clock run out.
 */
class FakeImage {
  static last: FakeImage | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 800;
  naturalHeight = 600;
  private _src = '';

  constructor() {
    FakeImage.last = this;
  }

  set src(value: string) {
    this._src = value;
  }
  get src(): string {
    return this._src;
  }

  succeed() {
    this.onload?.();
  }
  fail() {
    this.onerror?.();
  }
}

const withFakeImage = () => {
  (globalThis as unknown as { Image: unknown }).Image = FakeImage;
  FakeImage.last = null;
};

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as unknown as { Image?: unknown }).Image;
});

describe('decodeImage', () => {
  it('resolves with the decoded image', async () => {
    withFakeImage();
    const promise = decodeImage('data:image/png;base64,xxx', 'test photo');
    FakeImage.last!.succeed();
    const img = await promise;
    expect(img.naturalWidth).toBe(800);
  });

  it('rejects when the image fails to decode, naming the asset', async () => {
    // Before this existed, a decode failure left the promise pending forever:
    // the branded PDF export ran on with no PDF, no error and no feedback.
    withFakeImage();
    const promise = decodeImage('bad', 'WUSATA logo');
    FakeImage.last!.fail();
    await expect(promise).rejects.toThrow(/WUSATA logo/);
  });

  it('rejects when nothing happens at all, naming the asset', async () => {
    withFakeImage();
    vi.useFakeTimers();
    const promise = decodeImage('never', 'template photo 3', 15000);
    const assertion = expect(promise).rejects.toThrow(/template photo 3/);
    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
  });

  it('says it timed out, so the cause is distinguishable from a bad file', async () => {
    withFakeImage();
    vi.useFakeTimers();
    const promise = decodeImage('never', 'logo', 5000);
    const assertion = expect(promise).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it('does not fire the timeout after a successful decode', async () => {
    withFakeImage();
    vi.useFakeTimers();
    const promise = decodeImage('ok', 'photo', 10000);
    FakeImage.last!.succeed();
    await expect(promise).resolves.toBeDefined();
    // If the timer were still armed it would reject an already-settled
    // promise, which surfaces as an unhandled rejection rather than a failure
    // here — so also assert no timer is left pending.
    await vi.advanceTimersByTimeAsync(20000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not fire the timeout after a failed decode', async () => {
    withFakeImage();
    vi.useFakeTimers();
    const promise = decodeImage('bad', 'photo', 10000);
    FakeImage.last!.fail();
    await expect(promise).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(20000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('assigns src only after the handlers are attached', async () => {
    // A cached image can fire onload synchronously on assignment. Setting src
    // first would miss it and then sit until the timeout.
    withFakeImage();
    let srcSetBeforeHandlers = false;
    class EagerImage extends FakeImage {
      set src(value: string) {
        if (!this.onload || !this.onerror) srcSetBeforeHandlers = true;
        super.src = value;
        this.onload?.();
      }
      get src(): string {
        return super.src;
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = EagerImage;

    await expect(decodeImage('cached', 'photo')).resolves.toBeDefined();
    expect(srcSetBeforeHandlers).toBe(false);
  });
});
