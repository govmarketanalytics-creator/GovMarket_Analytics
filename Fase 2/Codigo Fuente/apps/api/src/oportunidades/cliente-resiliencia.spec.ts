import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorConsulta, solicitarJson } from '../../../web/src/opportunities/consulta-http';

describe('Consultas: recuperación acotada y diagnóstico', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('comparte un solo reintento de un 503 y espera antes de enviarlo', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"datos":[1]}'));
    vi.stubGlobal('fetch', f);
    const a = solicitarJson('/recuperacion/503', 'sintetica');
    expect(solicitarJson('/recuperacion/503', 'sintetica')).toBe(a);
    await vi.advanceTimersByTimeAsync(399); expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(a).resolves.toEqual({ datos: [1] }); expect(f).toHaveBeenCalledTimes(2);
  });

  it('se detiene después de dos intentos', async () => {
    const f = vi.fn(async () => new Response('', { status: 502 })); vi.stubGlobal('fetch', f);
    const salida = solicitarJson('/recuperacion/502', 'sintetica').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await salida).toMatchObject({ estado: 502, tipo: 'http' }); expect(f).toHaveBeenCalledTimes(2);
  });

  for (const estado of [400, 401, 403, 429, 500]) {
    it(`no repite un HTTP ${estado}`, async () => {
      const f = vi.fn(async () => new Response('', { status: estado })); vi.stubGlobal('fetch', f);
      await expect(solicitarJson(`/recuperacion/${estado}`, 'sintetica')).rejects.toMatchObject({ estado });
      expect(f).toHaveBeenCalledTimes(1);
    });
  }

  it('respeta Retry-After y no acorta una pausa larga', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('', { status: 503, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', f); const a = solicitarJson('/recuperacion/espera', 'sintetica');
    await vi.advanceTimersByTimeAsync(1999); expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); await a; expect(f).toHaveBeenCalledTimes(2);
    f.mockResolvedValueOnce(new Response('', { status: 503, headers: { 'Retry-After': '120' } }));
    await expect(solicitarJson('/recuperacion/pausa', 'sintetica')).rejects.toMatchObject({ estado: 503 });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('identifica el timeout y evita duplicar la consulta pesada', async () => {
    const f = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    vi.stubGlobal('fetch', f);
    const salida = solicitarJson('/recuperacion/timeout', 'sintetica').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await salida).toMatchObject({ tipo: 'tiempo', estado: 0 }); expect(f).toHaveBeenCalledTimes(1);
  });

  it('incluye el reintento dentro del presupuesto total de 30 segundos', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('', { status: 504 }))
      .mockImplementation((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      }));
    vi.stubGlobal('fetch', f);
    const salida = solicitarJson('/recuperacion/presupuesto', 'sintetica').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await salida).toMatchObject({ tipo: 'tiempo' }); expect(f).toHaveBeenCalledTimes(2);
  });

  it('recupera una pérdida de conexión con un solo reintento de lectura', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', f); const a = solicitarJson('/recuperacion/red', 'sintetica');
    await vi.advanceTimersByTimeAsync(400); await expect(a).resolves.toEqual({}); expect(f).toHaveBeenCalledTimes(2);
  });

  it('distingue JSON inválido y permite un reintento manual nuevo', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('<html>Error</html>')).mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal('fetch', f);
    await expect(solicitarJson('/recuperacion/json', 'sintetica')).rejects.toMatchObject({ tipo: 'respuesta' });
    await expect(solicitarJson('/recuperacion/json', 'sintetica')).resolves.toEqual({ ok: true });
  });

  it('expone una referencia segura y oculta el cuerpo del error', async () => {
    const referencia = '11111111-2222-4333-8444-555555555555';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('DATOS-QUE-NO-DEBEN-MOSTRARSE', {
      status: 500, headers: { 'X-GMA-Request-Id': referencia },
    })));
    const error = await solicitarJson('/recuperacion/referencia', 'sintetica').catch((e: unknown) => e) as ErrorConsulta;
    expect(error.referencia).toBe(referencia); expect(error.message).toContain(referencia);
    expect(error.message).not.toContain('DATOS-QUE-NO-DEBEN-MOSTRARSE');
    expect(new ErrorConsulta(500, 'http', '<script>')).toMatchObject({ referencia: null });
  });
});
