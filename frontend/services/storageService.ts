/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { assertAllowedStorageFolder } from './firestoreAccess';
import { apiRequest } from './apiClient';

export interface UploadedCloudAttachment {
  storagePath: string;
  downloadUrl: string;
  fileSizeBytes: number;
  mimeType: string;
}

export const STORAGE_NOT_ENABLED_CODE = 'STORAGE_NOT_ENABLED';
export const STORAGE_NOT_ENABLED_MESSAGE =
  '[STORAGE_NOT_ENABLED] Storage is active via server-side file store.';

const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function sanitizeSegment(raw: string, fallback = 'item'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export function createStorageNotEnabledError(detail?: string): Error {
  const msg = detail ? `Storage operation failed (${detail})` : 'Storage operation failed.';
  const err = new Error(msg);
  (err as Error & { code?: string }).code = 'STORAGE_ERROR';
  return err;
}

export async function uploadAttachmentToFirebaseStorage(params: {
  file?: File | null;
  base64?: string;
  folder: string;
  fileName: string;
  contentType?: string;
  imageOnly?: boolean;
}): Promise<UploadedCloudAttachment> {
  const maxBytes = params.imageOnly ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES;
  const allowedMimes = params.imageOnly ? ALLOWED_IMAGE_MIME_TYPES : ALLOWED_DOCUMENT_MIME_TYPES;
  const resolvedMime = (params.contentType || params.file?.type || 'application/pdf').toLowerCase();
  const resolvedSize = params.file?.size || (params.base64 ? Math.round(params.base64.length * 0.75) : 0);

  if (!params.file && !params.base64) {
    throw new Error('[invalid-argument] Select a valid file attachment to upload.');
  }
  if (resolvedSize <= 0 || resolvedSize > maxBytes) {
    throw new Error('[invalid-argument] File size exceeds upload limit.');
  }
  if (!allowedMimes.has(resolvedMime)) {
    throw new Error(`[invalid-argument] Unsupported file type (${resolvedMime}).`);
  }

  const safeFolder = params.folder
    .split('/')
    .filter(Boolean)
    .map((seg) => sanitizeSegment(seg))
    .join('/');
  assertAllowedStorageFolder(safeFolder || 'documents');

  let base64Data = params.base64;
  if (!base64Data && params.file) {
    base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read file attachment.'));
      reader.readAsDataURL(params.file!);
    });
  }

  const response = await apiRequest<{
    storagePath: string;
    downloadUrl: string;
    fileSizeBytes: number;
    mimeType: string;
  }>('/api/erp/storage/upload', {
    method: 'POST',
    body: JSON.stringify({
      folder: safeFolder,
      fileName: params.fileName,
      contentType: resolvedMime,
      base64: base64Data,
    }),
  });

  if (!response.success || !response.data) {
    throw new Error(response.message || 'Storage upload failed on server.');
  }

  return response.data;
}

export async function uploadImageAssetToFirebaseStorage(params: {
  file: File;
  folder: string;
  assetKey: string;
}): Promise<UploadedCloudAttachment> {
  return uploadAttachmentToFirebaseStorage({
    file: params.file,
    folder: params.folder,
    fileName: `${sanitizeSegment(params.assetKey)}_${params.file.name}`,
    contentType: params.file.type || 'image/png',
    imageOnly: true,
  });
}

export async function resolveStorageDownloadUrl(
  storagePath?: string | null,
  fallbackUrl?: string | null
): Promise<string | null> {
  if (!storagePath) return fallbackUrl || null;
  if (storagePath.startsWith('http://') || storagePath.startsWith('https://') || storagePath.startsWith('data:')) {
    return storagePath;
  }
  const clean = storagePath.replace(/^\/+/, '');
  return `/api/erp/storage/files/${clean}`;
}

export async function downloadCloudAttachment(params: {
  storageUrl?: string | null;
  storagePath?: string | null;
  fileName: string;
  fallbackBase64?: string | null;
  fallbackMimeType?: string;
}): Promise<boolean> {
  try {
    const url = await resolveStorageDownloadUrl(params.storagePath, params.storageUrl);
    if (!url) {
      if (params.fallbackBase64) {
        const link = document.createElement('a');
        link.href = params.fallbackBase64.startsWith('data:')
          ? params.fallbackBase64
          : `data:${params.fallbackMimeType || 'application/octet-stream'};base64,${params.fallbackBase64}`;
        link.download = params.fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        return true;
      }
      return false;
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to download file.');
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = params.fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    return true;
  } catch (err) {
    console.error('Cloud attachment download error:', err);
    return false;
  }
}
