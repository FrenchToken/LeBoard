import { z } from 'zod';
import { SIGHT_IMAGE_SIDE, SIGHT_JPEG_BYTES, untrustedSurface, withheld, type PageCapture } from '../shared/page-sight';
import { isCareerText } from '../shared/private-text';

/** One bounded screenshot travels inside a send, never through the tab broadcast. */
export const PageCaptureSchema = z.object({
  url: z.string().url().max(4000).refine(value => {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.username && !url.password;
  }),
  title: z.string().min(1).max(250).refine(value => !/[\r\n\x00-\x1f\x7f]/.test(value)),
  at: z.string().datetime(),
  image: z.object({
    data: z.string().max(Math.ceil(SIGHT_JPEG_BYTES * 4 / 3)).regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .refine(value => {
        const bytes = Buffer.from(value, 'base64');
        return bytes.length <= SIGHT_JPEG_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8;
      }),
    width: z.number().int().min(1).max(SIGHT_IMAGE_SIDE),
    height: z.number().int().min(1).max(SIGHT_IMAGE_SIDE),
  }).strict().optional(),
  notCaptured: z.enum(['mail', 'external', 'changed', 'failed', 'private']).optional(),
}).strict();

/** Check the URL again and discard pixels for refused or incomplete captures. */
export function checkedPageCapture(capture: PageCapture): PageCapture {
  const notCaptured = untrustedSurface(capture.url) ?? (isCareerText(capture.title) ? 'private' : capture.notCaptured);
  const { image, ...page } = capture;
  return notCaptured ? withheld({ ...page, notCaptured }) : image ? { ...page, image } : { ...page, notCaptured: 'failed' };
}
