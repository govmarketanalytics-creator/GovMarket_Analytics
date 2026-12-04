import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsultasMercadoPausadas, ControlConsultasService } from './control-consultas.service';
import { MercadoPublicoService } from './mercado-publico.service';

function preparar(habilitada = true, limite = 2) {
  const rows: string[] = [], consultas: string[] = [];
  const estado = { pausado_hasta: new Date(0), proxima_solicitud_en: new Date(0), limitaciones_consecutivas: 0 };
  let cola = Promise.resolve();
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    consultas.push(sql);
    if (sql.includes('COUNT(*)')) return [{ usadas: rows.length, primera: new Date(Date.now() - 1000) }];
    if (sql.startsWith('SELECT pausado_hasta')) return [{ ...estado, ahora: new Date() }];
    if (sql.startsWith('SELECT limitaciones_consecutivas')) return [{ ...estado }];
    if (sql.startsWith('INSERT INTO mercado_publico_solicitudes')) rows.push(String(params?.[0]));
    if (sql.includes('SET proxima_solicitud_en')) estado.proxima_solicitud_en = new Date(Date.now() + Number(params?.[1]));
    if (sql.includes('SET pausado_hasta')) {
      estado.pausado_hasta = new Date(Math.max(estado.pausado_hasta.getTime(), (params![1] as Date).getTime()));
      estado.limitaciones_consecutivas += 1;
      return [{ pausado_hasta: estado.pausado_hasta }];
    }
    if (sql.includes('SET limitaciones_consecutivas = 0') && estado.pausado_hasta.getTime() <= Date.now()) estado.limitaciones_consecutivas = 0;
    return [];
  });
  const qr = { connect: vi.fn(), release: vi.fn(), query: vi.fn(async (sql: string) => {
    consultas.push(sql); return [{ obtenido: true }];
  }) };
  const ds = { query, createQueryRunner: () => qr,
    transaction: vi.fn((fn) => { const p = cola.then(() => fn({ query })); cola = p.catch(() => undefined); return p; }) };
  const valores = { MERCADO_PUBLICO_CONSULTAS_HABILITADAS: habilitada,
    MERCADO_PUBLICO_MAX_SOLICITUDES_24H: limite, MERCADO_PUBLICO_TICKET: 'ticket-sintetico-no-real',
    MERCADO_PUBLICO_API_URL: 'https://api.mercadopublico.cl/servicios/v1/publico', MERCADO_PUBLICO_TIMEOUT_MS: 5000,
    MERCADO_PUBLICO_DELAY_MS: 0, MERCADO_PUBLICO_PAUSA_429_MINUTOS: 60,
    MERCADO_PUBLICO_MAX_RETRIES: 1, MERCADO_PUBLICO_RETRY_BASE_DELAY_MS: 0 };
  const config = { getOrThrow: (key: string) => valores[key as keyof typeof valores] } as ConfigService;
  const control = new ControlConsultasService(ds as unknown as DataSource, config);
  return { control, ds, qr, rows, consultas, config, estado, valores };
}

describe('Consumo controlado, sin HTTP real ni PostgreSQL real', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  it('deshabilitada no reserva cuota, abre bloqueo ni envia HTTP', async () => {
    const p = preparar(false); const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    await expect(new MercadoPublicoService(p.config, p.control).listarLicitacionesActivas()).rejects.toMatchObject({ motivo: 'deshabilitado' });
    await expect(p.control.conBloqueo(async () => 1)).rejects.toMatchObject({ motivo: 'deshabilitado' });
    expect(p.ds.transaction).not.toHaveBeenCalled(); expect(p.qr.connect).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reserva antes de enviar y nunca almacena el ticket en claro', async () => {
    const p = preparar();
    await p.control.reservarSolicitud();
    expect(p.rows).toHaveLength(1); expect(p.rows[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(p.rows[0]).not.toContain('ticket-sintetico');
    expect(p.consultas[0]).toContain('pg_advisory_xact_lock');
    expect(p.consultas.find((s) => s.includes('COUNT(*)'))).toContain("INTERVAL '24 hours'");
    expect(p.consultas.findIndex((s) => s.includes('pg_advisory_xact_lock'))).toBeLessThan(p.consultas.findIndex((s) => s.startsWith('INSERT INTO mercado_publico_solicitudes')));
  });
  it('impide nuevas solicitudes al agotarse el presupuesto incluso con llamadas concurrentes', async () => {
    const p = preparar(true, 2);
    const r = await Promise.allSettled(Array.from({ length: 5 }, () => p.control.reservarSolicitud()));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(2); expect(p.rows).toHaveLength(2);
    expect(p.consultas.filter((x) => x.includes('pg_advisory_xact_lock'))).toHaveLength(5);
    // La serializacion del adaptador modela el bloqueo transaccional PostgreSQL;
    // no se presenta como una prueba de concurrencia contra el motor real.
  });
  it('el presupuesto no puede producir disponibilidad negativa', async () => {
    const p = preparar(true, 1); p.rows.push('A', 'B');
    expect(await p.control.consultarPresupuesto()).toEqual({ limite: 1, utilizadas: 2, disponibles: 0 });
  });
  it('un 429 consume una reserva y detiene los reintentos inmediatos', async () => {
    const p = preparar(true, 4); const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Cantidad: 0, FechaCreacion: '2026-11-18T12:00:00Z', Version: 'v1', Listado: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new MercadoPublicoService(p.config, p.control).listarLicitacionesActivas()).rejects.toMatchObject({ motivo: 'limitacion_remota' });
    expect(fetchMock).toHaveBeenCalledOnce(); expect(p.rows).toHaveLength(1);
    expect(p.estado.pausado_hasta.getTime()).toBeGreaterThan(Date.now());
  });
  it('otro proceso respeta la pausa persistida y no consume otra reserva', async () => {
    const p = preparar(true, 1); const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 429, headers: { 'retry-after': '0' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new MercadoPublicoService(p.config, p.control).listarLicitacionesActivas()).rejects.toMatchObject({ motivo: 'limitacion_remota' });
    const reiniciado = new ControlConsultasService(p.ds as unknown as DataSource, p.config);
    await expect(new MercadoPublicoService(p.config, reiniciado).listarLicitacionesActivas()).rejects.toMatchObject({ motivo: 'limitacion_remota' });
    expect(fetchMock).toHaveBeenCalledOnce(); expect(p.rows).toHaveLength(1);
  });
  it('429 persistente pausa la extraccion en lugar de seguir con todos los codigos', async () => {
    const p = preparar(true, 5); vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 429, headers: { 'retry-after': '0' } })));
    await expect(new MercadoPublicoService(p.config, p.control).listarLicitacionesActivas()).rejects.toMatchObject({ motivo: 'limitacion_remota' });
    expect(p.rows).toHaveLength(1);
  });
  it('un error de red no devuelve una reserva ya consumida', async () => {
    const p = preparar(); vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('red-no-disponible')));
    await expect(new MercadoPublicoService(p.config, p.control).listarLicitacionesActivas()).rejects.toThrow();
    expect(p.rows).toHaveLength(1);
  });
  it('un fallo del contador detiene la solicitud antes de acceder a la API', async () => {
    const p = preparar(); p.ds.transaction.mockRejectedValue(new Error('contador no disponible'));
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    await expect(new MercadoPublicoService(p.config, p.control).listarLicitacionesActivas()).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('libera el bloqueo y la conexion si el trabajo termina con error', async () => {
    const p = preparar(); await expect(p.control.conBloqueo(async () => { throw new Error('fallo'); })).rejects.toThrow('fallo');
    expect(p.qr.query.mock.calls.at(-1)?.[0]).toContain('pg_advisory_unlock'); expect(p.qr.release).toHaveBeenCalledOnce();
  });
  it('un proceso ocupado no ejecuta otro trabajo ni libera el bloqueo de otro proceso', async () => {
    const p = preparar(); p.qr.query.mockResolvedValue([{ obtenido: false }]); const fn = vi.fn();
    await expect(p.control.conBloqueo(fn)).rejects.toBeInstanceOf(ConsultasMercadoPausadas);
    expect(fn).not.toHaveBeenCalled(); expect(p.qr.query).toHaveBeenCalledOnce(); expect(p.qr.release).toHaveBeenCalledOnce();
  });

  it.each(['90000', 'Wed, 25 Nov 2026 22:00:00 GMT'])('respeta Retry-After %s aunque supere un minuto y un día', async (encabezado) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-24T21:00:00Z'));
    const p = preparar(); const hasta = await p.control.registrarLimitacionRemota(encabezado);
    const esperado = encabezado === '90000' ? Date.now() + 90000000 : Date.parse(encabezado);
    expect(hasta.getTime()).toBe(esperado);
  });

  it('un encabezado inválido aplica espera exponencial persistente, con máximo de 24 horas', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-24T21:00:00Z'));
    const p = preparar();
    expect((await p.control.registrarLimitacionRemota('inválido')).getTime()).toBe(Date.now() + 3600000);
    expect((await p.control.registrarLimitacionRemota(null)).getTime()).toBe(Date.now() + 7200000);
    p.estado.limitaciones_consecutivas = 20;
    expect((await p.control.registrarLimitacionRemota(null)).getTime()).toBe(Date.now() + 86400000);
  });

  it('reanuda al terminar la espera y reinicia la progresión tras una respuesta válida', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-24T21:00:00Z'));
    const p = preparar(true, 5);
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Cantidad: 0, FechaCreacion: '2026-11-24T22:01:00Z', Version: 'v1', Listado: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const cliente = new MercadoPublicoService(p.config, p.control);
    await expect(cliente.listarLicitacionesActivas()).rejects.toMatchObject({ motivo: 'limitacion_remota' });
    vi.setSystemTime(new Date(p.estado.pausado_hasta.getTime() + 1));
    await cliente.listarLicitacionesActivas();
    expect(fetchMock).toHaveBeenCalledTimes(2); expect(p.estado.limitaciones_consecutivas).toBe(0);
  });

  it('espacia reservas sin mantener abierta una transacción durante la espera', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-24T21:00:00Z'));
    const p = preparar(true, 5); p.valores.MERCADO_PUBLICO_DELAY_MS = 2500;
    await p.control.reservarSolicitud(); const segunda = p.control.reservarSolicitud();
    await vi.advanceTimersByTimeAsync(2499); expect(p.rows).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); await segunda;
    expect(p.rows).toHaveLength(2);
  });
});
