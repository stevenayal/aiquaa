import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag, revalidatePath } from 'next/cache';
import { timingSafeEqual } from 'node:crypto';

/**
 * Invalidación de caché bajo demanda.
 *
 * `tag` y `path` llegan desde la query y terminan en revalidateTag/
 * revalidatePath, que son primitivas de purga: con `?path=/` se vacía el caché
 * entero y cada request posterior pega al origen. Antes se pasaban tal cual, y
 * además `NODE_ENV === 'development'` saltaba la autenticación por completo, así
 * que en cualquier deploy que quedara en ese modo el endpoint estaba abierto.
 *
 * Ahora: sin bypass por entorno, token comparado en tiempo constante, y tag y
 * path validados contra listas explícitas. Agregar un destino nuevo es sumarlo
 * acá, que es justamente el punto: la superficie es revisable de un vistazo.
 */

/** Tags que el sistema realmente usa. */
const ALLOWED_TAGS = new Set<string>(['blog', 'posts', 'reportes', 'empresas']);

/** Paths revalidables. Coincidencia exacta: nada de prefijos ni comodines. */
const ALLOWED_PATHS = new Set<string>([
  '/',
  '/blog',
  '/empresas',
  '/comunidad/reportes',
  '/ranking',
  '/assessments',
  '/labs',
]);

/**
 * Comparación en tiempo constante. `!==` corta en el primer byte distinto, lo
 * que filtra el prefijo correcto a través del tiempo de respuesta.
 */
function tokenMatches(provided: string | null, expected: string | undefined) {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  // timingSafeEqual exige igual longitud; comparar contra sí mismo mantiene el
  // costo constante cuando difieren, sin revelar la longitud esperada.
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token');
    const tag = searchParams.get('tag');
    const path = searchParams.get('path');

    // Sin REVALIDATE_TOKEN configurado no hay forma de autenticar: se cierra.
    if (!tokenMatches(token, process.env.REVALIDATE_TOKEN)) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    }

    if (!tag && !path) {
      return NextResponse.json(
        { error: 'Tag or path is required' },
        { status: 400 }
      );
    }

    if (tag && !ALLOWED_TAGS.has(tag)) {
      return NextResponse.json({ error: 'Unknown tag' }, { status: 400 });
    }

    if (path && !ALLOWED_PATHS.has(path)) {
      return NextResponse.json({ error: 'Unknown path' }, { status: 400 });
    }

    if (tag) revalidateTag(tag);
    if (path) revalidatePath(path);

    return NextResponse.json({
      revalidated: true,
      tag: tag || null,
      path: path || null,
    });
  } catch (error) {
    console.error('Error revalidating:', error);
    return NextResponse.json({ error: 'Error revalidating' }, { status: 500 });
  }
}
