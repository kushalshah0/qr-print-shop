import { t } from '@/i18n';
import { api, ApiError } from './api';
import type { OrderView } from './types';

const MAX_BYTES = 25 * 1024 * 1024;
const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
};
export const ACCEPT = '.pdf,.jpg,.jpeg,.png,.heic,.heif,application/pdf,image/jpeg,image/png,image/heic,image/heif';

/** Content type to declare. Some phones give HEIC files an empty type, so fall back to the extension. */
export function declaredType(file: File): string | null {
  if (Object.values(TYPES).includes(file.type)) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return TYPES[ext] ?? null;
}

/** Quick checks before uploading; the server checks the real bytes again. */
export function precheck(file: File): string | null {
  if (file.size > MAX_BYTES) return t.files.tooBig(file.name);
  if (!declaredType(file)) return t.files.wrongType(file.name);
  return null;
}

/**
 * Files picked on the shop page, waiting for the order page to upload them.
 * Survives client-side navigation because it lives in the module, not a component.
 */
const pending = new Map<string, File[]>();
export function stashFiles(orderId: string, files: File[]): void {
  pending.set(orderId, [...(pending.get(orderId) ?? []), ...files]);
}
export function takeFiles(orderId: string): File[] {
  const files = pending.get(orderId) ?? [];
  pending.delete(orderId);
  return files;
}

export function put(url: string, file: File, contentType: string, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(t.files.uploadFailed, xhr.status)));
    xhr.onerror = () => reject(new ApiError(t.files.uploadFailed, 0));
    xhr.send(file);
  });
}

/** Signed URL from the API, bytes straight to R2, then tell the API the file is there. */
export async function uploadFile(orderId: string, file: File, onProgress: (pct: number) => void): Promise<OrderView> {
  const contentType = declaredType(file)!;
  const slot = await api<{ fileId: string; uploadUrl: string }>(`/orders/${orderId}/files/upload-url`, {
    method: 'POST',
    json: { fileName: file.name, contentType, size: file.size },
  });
  await put(slot.uploadUrl, file, contentType, onProgress);
  return api<OrderView>(`/orders/${orderId}/files`, { method: 'POST', json: { fileId: slot.fileId } });
}

const lastOrderKey = (slug: string) => `qrprint:order:${slug}`;
export function rememberOrder(slug: string, order: { id: string; pickupCode: string }): void {
  try {
    localStorage.setItem(lastOrderKey(slug), JSON.stringify({ id: order.id, code: order.pickupCode }));
  } catch {}
}
export function lastOrder(slug: string): { id: string; code: string } | null {
  try {
    return JSON.parse(localStorage.getItem(lastOrderKey(slug)) ?? 'null');
  } catch {
    return null;
  }
}
export function forgetOrder(slug: string): void {
  try {
    localStorage.removeItem(lastOrderKey(slug));
  } catch {}
}
