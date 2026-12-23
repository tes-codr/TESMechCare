import { z } from 'zod';

// File input (M2-5, architecture 7.1, D-052): what staff, distributor users and engineers may
// upload before M5. HEIC arrives with conversion in M5; customers upload only from M5 step (d).
// The API checks the type again from the content (magic bytes) once the file is uploaded.

/** Allowed types and the extensions that go with each. */
export const UPLOAD_TYPES = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'text/csv': ['csv'],
} as const;
export type UploadType = keyof typeof UPLOAD_TYPES;

/** Which size limit (tenant setting fileLimits) applies to a type. */
export function limitKind(type: UploadType): 'imageMb' | 'pdfMb' | 'csvMb' {
  return type === 'application/pdf' ? 'pdfMb' : type === 'text/csv' ? 'csvMb' : 'imageMb';
}

export const newUploadSchema = z
  .object({
    /** Made by the browser, so a repeated request makes no second file. */
    id: z.uuid(),
    filename: z.string().trim().min(1, 'Choose a file').max(255),
    contentType: z.enum(Object.keys(UPLOAD_TYPES) as [UploadType, ...UploadType[]], {
      message: 'Only JPEG, PNG, WebP, PDF or CSV files',
    }),
    size: z.number().int().positive('The file is empty'),
  })
  .strict();
export type NewUpload = z.infer<typeof newUploadSchema>;

export const ATTACHMENT_CATEGORIES = [
  'manual',
  'drawing',
  'certificate',
  'photo',
  'invoice_copy',
  'other',
] as const;

export const newAttachmentSchema = z
  .object({
    id: z.uuid(),
    fileId: z.uuid(),
    category: z.enum(ATTACHMENT_CATEGORIES),
    title: z.string().trim().min(1, 'Give it a title').max(200),
  })
  .strict();

/** Attachments are never deleted: `removed: true` hides one (removed_at). */
export const attachmentPatchSchema = z
  .object({
    version: z.number().int().positive(),
    title: z.string().trim().min(1, 'Give it a title').max(200).optional(),
    category: z.enum(ATTACHMENT_CATEGORIES).optional(),
    removed: z.literal(true).optional(),
  })
  .strict();
