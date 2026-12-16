import { z } from 'zod';
import { env } from '../env';
import { isUploadUrl } from './urls';

/**
 * Logo, background, PDF and images of pages and menus: only files uploaded here first (POST /uploads);
 * local blob: or third-party URLs are rejected, and so is anything that isn't exactly `/uploads/<uuid>.<ext>`.
 */
export const file = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) => isUploadUrl(v, env.PUBLIC_URL),
    'Envie o arquivo pelo painel antes de salvar.',
  );
