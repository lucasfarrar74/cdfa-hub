// WUSATA template image assets — imported as URLs via Vite, loaded on demand
import image1Url from '../assets/wusata/image1.jpeg';
import image2Url from '../assets/wusata/image2.jpeg';
import image3Url from '../assets/wusata/image3.jpeg';
import image4Url from '../assets/wusata/image4.jpeg';
import image5Url from '../assets/wusata/image5.jpeg';
import logoUrl from '../assets/wusata/image6.svg';
import { decodeImage } from './decodeImage';

const imageUrls = [image1Url, image2Url, image3Url, image4Url, image5Url];

/** Fetch, failing with the asset's name rather than a bare network error. */
async function fetchAsset(url: string, label: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not fetch ${label} (HTTP ${response.status})`);
  }
  return response;
}

/**
 * Read a blob as a data URL. FileReader's `onloadend` fires on failure too,
 * leaving `result` null, so the error path is handled explicitly instead of
 * letting a null slip downstream and fail somewhere less obvious.
 */
function blobToDataUrl(blob: Blob, label: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${label}`));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error(`Could not read ${label}`));
        return;
      }
      resolve(result);
    };
    reader.readAsDataURL(blob);
  });
}

export interface WusataImage {
  dataUrl: string;
  width: number;
  height: number;
  aspectRatio: number; // width / height
}

let cachedImages: WusataImage[] | null = null;

/**
 * Load all WUSATA template images as base64 data URIs with dimensions.
 * Results are cached after first load.
 */
export async function loadWusataImages(): Promise<WusataImage[]> {
  if (cachedImages) return cachedImages;

  const results = await Promise.all(
    imageUrls.map(async (url, i) => {
      const label = `template photo ${i + 1}`;
      const response = await fetchAsset(url, label);
      const blob = await response.blob();
      const dataUrl = await blobToDataUrl(blob, label);

      // Get image dimensions
      const img = await decodeImage(dataUrl, label);
      const width = img.naturalWidth;
      const height = img.naturalHeight;

      return { dataUrl, width, height, aspectRatio: width / height };
    })
  );

  cachedImages = results;
  return results;
}

let cachedLogo: string | null = null;

/**
 * Load the WUSATA SVG logo as a PNG data URL for jsPDF embedding.
 */
export async function loadWusataLogo(): Promise<string> {
  if (cachedLogo) return cachedLogo;

  // Load SVG and render to canvas at high resolution
  const response = await fetchAsset(logoUrl, 'WUSATA logo');
  const svgText = await response.text();

  const canvas = document.createElement('canvas');
  const scale = 4; // render at 4x for quality
  canvas.width = 211 * scale;
  canvas.height = 152 * scale;
  const ctx = canvas.getContext('2d')!;

  const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
  const svgUrl = URL.createObjectURL(svgBlob);

  // Revoke in `finally`: on the failure paths the URL would otherwise leak,
  // and those are exactly the paths that now actually happen.
  try {
    const img = await decodeImage(svgUrl, 'WUSATA logo');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }

  cachedLogo = canvas.toDataURL('image/png');
  return cachedLogo;
}
