/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  compressCustomerPhoto,
  validateCustomerPhotoFile,
} from '../utils/customerValidation';
import { uploadAttachmentToFirebaseStorage } from './storageService';

export interface CustomerPhotoUploadResult {
  photoStoragePath: string;
  photoDownloadURL: string;
  fileSizeBytes: number;
  mimeType: string;
}

/**
 * Robust customer photo upload helper backed by the permanent server storage API.
 */
export async function uploadCustomerPhotoToStorage(params: {
  customerId: string;
  file: File | Blob;
  fileName?: string;
  onProgress?: (percent: number) => void;
}): Promise<CustomerPhotoUploadResult> {
  const cleanCustomerId = String(params.customerId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanCustomerId) {
    throw new Error('[invalid-argument] Valid Customer ID is required before uploading customer photograph.');
  }

  const resolvedName =
    params.fileName ||
    (params.file instanceof File ? params.file.name : `profile_${Date.now()}.jpg`);

  const uploadFile = await compressCustomerPhoto(params.file, {
    maxWidth: 800,
    quality: 0.8,
    preferredFileName: resolvedName,
  });

  const validationErr = validateCustomerPhotoFile({
    name: uploadFile.name,
    type: uploadFile.type || 'image/jpeg',
    size: uploadFile.size,
  });
  if (validationErr) {
    throw new Error(validationErr);
  }

  if (params.onProgress) {
    params.onProgress(40);
  }

  const uploaded = await uploadAttachmentToFirebaseStorage({
    file: uploadFile,
    folder: `customers/${cleanCustomerId}`,
    fileName: resolvedName,
    contentType: uploadFile.type || 'image/jpeg',
    imageOnly: true,
  });

  if (params.onProgress) {
    params.onProgress(100);
  }

  return {
    photoStoragePath: uploaded.storagePath,
    photoDownloadURL: uploaded.downloadUrl,
    fileSizeBytes: uploaded.fileSizeBytes,
    mimeType: uploaded.mimeType,
  };
}

export async function deleteCustomerPhotoFromStorage(photoStoragePath?: string | null): Promise<void> {
  if (!photoStoragePath) return;
  // Cleanup handled by customer record update or server storage pruning
}
