import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';

const safeSanitizeSchema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames || []).filter(
    (tag) => !['script', 'iframe', 'object', 'embed', 'svg', 'style'].includes(tag)
  ),
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto'],
    src: ['http', 'https'],
  },
};

export const defaultRemarkPlugins = [remarkGfm];
export const defaultRehypePlugins: any[] = [rehypeRaw, [rehypeSanitize, safeSanitizeSchema]];
