import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const revalidateTag = vi.fn();
const revalidatePath = vi.fn();

vi.mock('next/cache', () => ({
  revalidateTag: (...a: unknown[]) => revalidateTag(...a),
  revalidatePath: (...a: unknown[]) => revalidatePath(...a),
}));

import { POST } from '@/app/api/revalidate/route';

const TOKEN = 'token-de-prueba';

function call(query: string) {
  return POST(
    new NextRequest(`https://aiquaa.com/api/revalidate${query}`, {
      method: 'POST',
    })
  );
}

describe('POST /api/revalidate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REVALIDATE_TOKEN = TOKEN;
  });

  it('rechaza sin token', async () => {
    const res = await call('?tag=blog');

    expect(res.status).toBe(401);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it('rechaza con token incorrecto', async () => {
    const res = await call('?tag=blog&token=incorrecto');

    expect(res.status).toBe(401);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  // Antes `NODE_ENV === 'development'` saltaba la auth entera: en cualquier
  // deploy que quedara en ese modo el endpoint estaba abierto a cualquiera.
  it('no tiene bypass por NODE_ENV', async () => {
    const previo = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      const res = await call('?tag=blog');

      expect(res.status).toBe(401);
      expect(revalidateTag).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = previo;
    }
  });

  // Sin token configurado no hay con qué autenticar: tiene que cerrarse, no
  // quedar abierto porque la variable esté ausente.
  it('cierra cuando REVALIDATE_TOKEN no está configurado', async () => {
    delete process.env.REVALIDATE_TOKEN;
    const res = await call('?tag=blog&token=loquesea');

    expect(res.status).toBe(401);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it('revalida un tag conocido', async () => {
    const res = await call(`?tag=blog&token=${TOKEN}`);

    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledWith('blog');
  });

  it('revalida un path conocido', async () => {
    const res = await call(`?path=%2Fblog&token=${TOKEN}`);

    expect(res.status).toBe(200);
    expect(revalidatePath).toHaveBeenCalledWith('/blog');
  });

  // El punto del parche: `?path=/` purgaba el caché entero, y cualquier string
  // llegaba tal cual a las primitivas de invalidación.
  it('rechaza un tag fuera de la allowlist', async () => {
    const res = await call(`?tag=cualquier-cosa&token=${TOKEN}`);

    expect(res.status).toBe(400);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it('rechaza un path fuera de la allowlist', async () => {
    const res = await call(`?path=%2Fperfil&token=${TOKEN}`);

    expect(res.status).toBe(400);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('no acepta prefijos ni comodines, solo coincidencia exacta', async () => {
    for (const path of ['/blog/', '/blog/*', '/blog/../perfil', '/BLOG']) {
      vi.clearAllMocks();
      const res = await call(
        `?path=${encodeURIComponent(path)}&token=${TOKEN}`
      );

      expect(res.status, `path ${path}`).toBe(400);
      expect(revalidatePath).not.toHaveBeenCalled();
    }
  });

  it('exige tag o path', async () => {
    const res = await call(`?token=${TOKEN}`);

    expect(res.status).toBe(400);
  });
});
