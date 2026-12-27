/** @type {import('next').NextConfig} */

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://aiquaa.com';
const IS_PROD = process.env.NODE_ENV === 'production';

/**
 * Host exacto del proyecto Supabase, derivado de la URL configurada.
 *
 * Antes el fallback era 'https://*.supabase.co' y el allowlist de imagenes
 * tenia hardcodeado el wildcard, pese a que el comentario de al lado decia lo
 * contrario ("only the app's own Supabase project"). Cualquiera puede crear un
 * proyecto Supabase gratis, asi que el wildcard dejaba que una URL ajena
 * entrara como clave del cache de /_next/image y se sirviera contenido
 * arbitrario desde nuestro propio dominio.
 *
 * NEXT_PUBLIC_SUPABASE_URL no es obligatoria en scripts/check-env.js, asi que
 * el fallback se alcanza de verdad. Sin ella se devuelve null y el host no se
 * agrega a ninguna lista: falla cerrado en vez de abrirse a *.supabase.co.
 */
function supabaseHost() {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return null;
  try {
    const { hostname } = new URL(raw);
    return hostname.includes('*') ? null : hostname;
  } catch {
    return null;
  }
}

/**
 * Rutas de API que sirven solo datos publicos y estan cacheadas a proposito en
 * su propio route handler (revalidate / force-static). Quedan fuera del
 * no-store general de /api.
 */
const PUBLIC_CACHED_API = [
  '/api/community/members',
  '/api/challenge/openapi.json',
  '/api/github/reporters',
];

const SUPABASE_HOST = supabaseHost();
const SUPABASE_ORIGIN = SUPABASE_HOST ? `https://${SUPABASE_HOST}` : '';
const SUPABASE_WS = SUPABASE_HOST ? `wss://${SUPABASE_HOST}` : '';
const BACKEND_URL = process.env.NEXT_PUBLIC_API_URL || (IS_PROD ? '' : 'http://localhost:3001');

/**
 * Security headers applied to every response.
 * CSP uses nonce-based approach (Vercel injects __NEXT_NONCE__) — for now we
 * use a strict-but-compatible policy. Tighten `script-src` further once
 * inline script hashes are audited.
 */
const securityHeaders = [
  // Prevent clickjacking
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  // Prevent MIME-type sniffing
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Force HTTPS for 1 year, include subdomains
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  // Control referrer information
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Restrict browser features
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  },
  // Cross-origin isolation (allows SharedArrayBuffer if needed)
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  {
    key: 'Content-Security-Policy',
    value: [
      // Only load resources from own origin + specific trusted CDNs
      `default-src 'self'`,
      // Scripts: self + Next.js inline (unsafe-inline needed until nonce impl) + Vercel Analytics
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' https://vercel.live`,
      // Styles: self + inline (Tailwind) + Google Fonts
      `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
      // Fonts: Google Fonts
      `font-src 'self' https://fonts.gstatic.com`,
      // Images: self + Supabase Storage + GitHub avatars + Google avatars + YouTube thumbnails + DEV.to blog images
      ['img-src', "'self'", 'data:', 'blob:', SUPABASE_ORIGIN,
        'https://avatars.githubusercontent.com',
        'https://lh3.googleusercontent.com',
        'https://img.youtube.com',
        'https://*.vercel.app',
        'https://res.cloudinary.com',
        'https://dev-to-uploads.s3.amazonaws.com',
        'https://media.dev.to',
        'https://media2.dev.to'].filter(Boolean).join(' '),
      // API connections: Supabase + backend + Vercel
      // Las entradas vacias se filtran: sin Supabase configurado no queda un
      // hueco en la directiva, simplemente no se permite ese origen.
      ['connect-src', "'self'", SUPABASE_ORIGIN, BACKEND_URL,
        'https://vercel.live', SUPABASE_WS].filter(Boolean).join(' '),
      // Frames: only self (no iframes from third parties)
      `frame-src 'self' https://www.youtube.com`,
      // Form submissions only to self
      `form-action 'self'`,
      // No plugins
      `object-src 'none'`,
      // Upgrade insecure requests in production
      process.env.NODE_ENV === 'production' ? 'upgrade-insecure-requests' : '',
    ]
      .filter(Boolean)
      .join('; '),
  },
];

const nextConfig = {
  transpilePackages: ['@aiquaa/allpairs-core'],
  experimental: {
    // Evidence images are uploaded to Supabase Storage before submit, so
    // Server Actions can stay on the Next 13-compatible boolean setting.
    serverActions: true,
  },
  images: {
    // /_next/image cachea por (url, w, q), asi que la URL remota ES parte de la
    // clave del cache. Cada host de esta lista puede meter entradas en ese cache
    // y hacer que se sirvan desde nuestro dominio: va el host exacto, nunca un
    // wildcard de un proveedor multi-tenant.
    remotePatterns: [
      // localhost no tiene nada que hacer en el build de produccion
      ...(IS_PROD ? [] : [{ protocol: 'http', hostname: 'localhost' }]),
      ...(SUPABASE_HOST
        ? [{ protocol: 'https', hostname: SUPABASE_HOST }]
        : []),
      { protocol: 'https', hostname: 'img.youtube.com' },
      { protocol: 'https', hostname: 'lh3.googleusercontent.com' },
      { protocol: 'https', hostname: 'avatars.githubusercontent.com' },
      // DEV.to blog images
      { protocol: 'https', hostname: 'res.cloudinary.com' },
      { protocol: 'https', hostname: 'dev-to-uploads.s3.amazonaws.com' },
      { protocol: 'https', hostname: 'media.dev.to' },
      { protocol: 'https', hostname: 'media2.dev.to' },
    ],
  },
  // Apply security headers to all routes
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      /*
       * Las rutas de API con datos por usuario salian SIN ningun Cache-Control:
       * medido sobre un route handler force-dynamic que devuelve 200, Next no
       * emite el header. Por RFC 9111 §4.2.2 una respuesta 200 a un GET sin
       * Cache-Control, Expires ni Last-Modified es cacheable de forma
       * heuristica, asi que el navegador puede guardar y reusar la respuesta
       * autenticada: por ejemplo servir el perfil anterior con el boton Atras
       * despues de cerrar sesion.
       *
       * Se niega por defecto en toda /api para que una ruta nueva quede
       * cubierta sin que nadie se acuerde, y se exceptuan abajo las tres que
       * estan cacheadas a proposito y solo sirven datos publicos.
       */
      {
        source: '/api/:path*',
        // Sin Vary: Cookie a proposito. Next pisa Vary con el suyo
        // (RSC, Next-Router-State-Tree, ...) en los route handlers, asi que el
        // header se descartaba en silencio; y con no-store no hay nada que
        // reusar entre sesiones, que es lo que Vary vendria a evitar.
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
      // Excepciones: publicas y cacheadas deliberadamente (revalidate /
      // force-static en sus propios route handlers).
      ...PUBLIC_CACHED_API.map((source) => ({
        source,
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
          },
        ],
      })),
    ];
  },
  // Configuración de variables de entorno con valores por defecto
  env: {
    // En producción estas deben estar configuradas en Vercel
    NEXT_PUBLIC_API_URL:
      process.env.NEXT_PUBLIC_API_URL ||
      (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3001'),
    NEXT_PUBLIC_BACKEND_URL:
      process.env.NEXT_PUBLIC_BACKEND_URL ||
      (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3001'),
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '',
    NEXT_PUBLIC_GITHUB_CLIENT_ID: process.env.NEXT_PUBLIC_GITHUB_CLIENT_ID || '',
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  eslint: {
    ignoreDuringBuilds: false,
  },
};

export default nextConfig;
