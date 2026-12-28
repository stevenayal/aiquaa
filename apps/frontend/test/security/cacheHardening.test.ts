import { describe, it, expect, vi } from 'vitest';

/**
 * Regresiones del endurecimiento de caché.
 *
 * next.config.mjs se re-importa con una query distinta en cada caso para que el
 * registro de módulos lo reevalúe con el entorno que el test arma.
 */
async function loadConfig(env: Record<string, string | undefined>) {
  const previous = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    // resetModules en vez de una query en el especificador: Vite no puede
    // analizar un import dinámico con template literal.
    vi.resetModules();
    const mod = await import('../../next.config.mjs');
    const config = mod.default;
    const headerRules = await config.headers();
    const csp = headerRules
      .find((r: { source: string }) => r.source === '/:path*')
      .headers.find(
        (h: { key: string }) => h.key === 'Content-Security-Policy'
      ).value;
    return { config, headerRules, csp };
  } finally {
    process.env = previous;
  }
}

const SUPABASE = 'https://abcdefgh.supabase.co';

describe('allowlist del optimizador de imágenes', () => {
  // /_next/image cachea por (url, w, q): la URL remota es parte de la clave,
  // así que un wildcard multi-tenant deja que un tercero meta entradas en el
  // caché y que se sirvan desde nuestro dominio.
  it('no permite ningún wildcard de host', async () => {
    const { config } = await loadConfig({
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });

    for (const pattern of config.images.remotePatterns) {
      expect(pattern.hostname).not.toContain('*');
    }
  });

  it('usa el host exacto del proyecto Supabase configurado', async () => {
    const { config } = await loadConfig({
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });
    const hosts = config.images.remotePatterns.map(
      (p: { hostname: string }) => p.hostname
    );

    expect(hosts).toContain('abcdefgh.supabase.co');
  });

  // NEXT_PUBLIC_SUPABASE_URL no es obligatoria en scripts/check-env.js, así que
  // este camino se alcanza de verdad: debe cerrarse, no abrirse al wildcard.
  it('sin la URL configurada no agrega ningún host de Supabase', async () => {
    const { config } = await loadConfig({
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: undefined,
    });
    const hosts = config.images.remotePatterns.map(
      (p: { hostname: string }) => p.hostname
    );

    expect(hosts.some((h: string) => h.includes('supabase'))).toBe(false);
  });

  it('no expone localhost en producción', async () => {
    const { config } = await loadConfig({
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });
    const hosts = config.images.remotePatterns.map(
      (p: { hostname: string }) => p.hostname
    );

    expect(hosts).not.toContain('localhost');
  });
});

describe('CSP', () => {
  it('no deja wildcards de Supabase en img-src ni connect-src', async () => {
    const { csp } = await loadConfig({
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });

    expect(csp).not.toContain('*.supabase.co');
    expect(csp).toContain('https://abcdefgh.supabase.co');
  });

  it('no deja huecos ni localhost cuando falta configuración en producción', async () => {
    const { csp } = await loadConfig({
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      NEXT_PUBLIC_API_URL: undefined,
    });

    expect(csp).not.toContain('  ');
    expect(csp).not.toContain('localhost');
  });
});

describe('Cache-Control de las rutas de API', () => {
  // Medido: un route handler force-dynamic que devuelve 200 sale sin ningún
  // Cache-Control, y por RFC 9111 §4.2.2 eso es cacheable de forma heurística.
  it('niega el almacenamiento en toda /api por defecto', async () => {
    const { headerRules } = await loadConfig({
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });
    const rule = headerRules.find(
      (r: { source: string }) => r.source === '/api/:path*'
    );

    expect(rule).toBeDefined();
    const cc = rule.headers.find(
      (h: { key: string }) => h.key === 'Cache-Control'
    );
    expect(cc.value).toContain('no-store');
  });

  it('exceptúa solo las rutas públicas cacheadas a propósito', async () => {
    const { headerRules } = await loadConfig({
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });
    const exceptions = headerRules
      .filter(
        (r: { source: string }) =>
          r.source.startsWith('/api/') && r.source !== '/api/:path*'
      )
      .map((r: { source: string }) => r.source);

    expect(exceptions.sort()).toEqual(
      [
        '/api/challenge/openapi.json',
        '/api/community/members',
        '/api/github/reporters',
      ].sort()
    );
  });

  it('las excepciones van después de la regla general para que la pisen', async () => {
    const { headerRules } = await loadConfig({
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
    });
    const sources = headerRules.map((r: { source: string }) => r.source);
    const general = sources.indexOf('/api/:path*');
    const excepcion = sources.indexOf('/api/community/members');

    expect(general).toBeGreaterThanOrEqual(0);
    expect(excepcion).toBeGreaterThan(general);
  });
});
