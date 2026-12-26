import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import type { PluggableList } from 'unified';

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
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';

export const defaultRehypePlugins: PluggableList = [rehypeRaw, [rehypeSanitize, safeSanitizeSchema]];
