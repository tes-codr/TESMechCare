import { UPLOAD_TYPES, type UploadType } from '@machinecare/shared';
import { ApiError, api } from '../access/api';

// Uploading a file (M2-5, architecture 7.1): ask the API for a signed link, send the bytes
// straight to the file host, then ask the API to check what arrived. The bytes never pass
// through the API. Returns the new file's ID, ready to attach to a record.

export const ACCEPT = Object.values(UPLOAD_TYPES)
  .flat()
  .map((ext) => `.${ext}`)
  .join(',');

/** The type the browser reports, or one from the extension when it reports none (CSV). */
function typeOf(file: File): UploadType | undefined {
  if (file.type in UPLOAD_TYPES) return file.type as UploadType;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return (Object.entries(UPLOAD_TYPES) as [UploadType, readonly string[]][]).find(([, exts]) =>
    exts.includes(ext),
  )?.[0];
}

export async function uploadFile(file: File): Promise<string> {
  const contentType = typeOf(file);
  if (!contentType) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Only JPEG, PNG, WebP, PDF or CSV files', null);
  }
  const id = crypto.randomUUID();
  const created = await api<{ upload: { url: string; headers: Record<string, string> } }>(
    'POST',
    '/files',
    {
      id,
      filename: file.name,
      contentType,
      size: file.size,
    },
  );
  let sent: Response;
  try {
    sent = await fetch(created.upload.url, {
      method: 'PUT',
      headers: created.upload.headers,
      body: file,
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      'The file could not be sent. Check your connection and try again.',
      null,
    );
  }
  if (!sent.ok) {
    throw new ApiError(
      sent.status,
      'UPLOAD_FAILED',
      'The file could not be stored. Try again.',
      null,
    );
  }
  await api('POST', `/files/${id}/complete`);
  return id;
}

/** Opens a file through a short-lived signed link (scope checked by the API). */
export async function openFile(fileId: string): Promise<void> {
  const result = await api<{ download: { url: string } }>('GET', `/files/${fileId}`);
  window.location.assign(result.download.url);
}
