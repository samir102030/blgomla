import React from "react";
import { Helmet } from "react-helmet-async";

interface SEOProps {
  title?: string;
  description?: string;
  image?: string;
  url?: string;
  type?: "website" | "article" | "product";
  noindex?: boolean;
  /** One or more JSON-LD structured-data objects (schema.org) for rich results. */
  jsonLd?: Record<string, unknown> | Record<string, unknown>[];
}

const DEFAULT_TITLE = "Belgomla — IT & Networking Marketplace";
const DEFAULT_DESCRIPTION =
  "Egypt's premier marketplace for IT, networking, and technology products. Shop routers, switches, cables, servers, and more at the best prices.";
const DEFAULT_IMAGE = "/icons/og-image.png";
export const SITE_ORIGIN = "https://www.belgmla.com";
const SITE_NAME = "Belgomla";

const SEO: React.FC<SEOProps> = ({
  title,
  description = DEFAULT_DESCRIPTION,
  image = DEFAULT_IMAGE,
  url,
  type = "website",
  noindex = false,
  jsonLd,
}) => {
  const fullTitle = title ? `${title} | ${SITE_NAME}` : DEFAULT_TITLE;
  const path = url
    ? new URL(url, SITE_ORIGIN)
    : new URL(typeof window === "undefined" ? "/" : window.location.href, SITE_ORIGIN);
  const canonical = new URL(path.pathname + path.search, SITE_ORIGIN);
  for (const key of [...canonical.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ["gclid", "fbclid"].includes(key)) canonical.searchParams.delete(key);
  }
  const canonicalUrl = canonical.href;
  const socialImage = new URL(image || DEFAULT_IMAGE, SITE_ORIGIN).href;
  const jsonLdBlocks = jsonLd
    ? Array.isArray(jsonLd)
      ? jsonLd
      : [jsonLd]
    : [];

  return (
    <Helmet>
      <title>{fullTitle}</title>
      <meta name="description" content={description} />
      {noindex && <meta name="robots" content="noindex, nofollow" />}
      {canonicalUrl && <link rel="canonical" href={canonicalUrl} />}

      {/* JSON-LD structured data for Google rich results / Shopping */}
      {jsonLdBlocks.map((block, i) => (
        <script key={i} type="application/ld+json">
          {JSON.stringify(block)}
        </script>
      ))}

      {/* Open Graph */}
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:type" content={type} />
      <meta property="og:site_name" content={SITE_NAME} />
      <meta property="og:image" content={socialImage} />
      {canonicalUrl && <meta property="og:url" content={canonicalUrl} />}

      {/* Twitter */}
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={socialImage} />
    </Helmet>
  );
};

export default SEO;
