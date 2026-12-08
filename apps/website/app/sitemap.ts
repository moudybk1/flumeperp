import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site';

// One page. No lastModified: with Cache Components, new Date() here would render it on every request.
export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: SITE_URL, changeFrequency: 'weekly', priority: 1 }];
}
